import path from 'node:path';
import { skillMetadata } from './skill-registry';
import { checkNativeMcp } from './native-mcp-check';
import { stringify as yaml } from 'yaml';
import { lock } from 'proper-lockfile';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import type { AgentId } from '../shared/types';
import type { SkillAccess, WorkspaceSkill } from '../shared/skills';
import {
  integrationTargets,
  type IntegrationInventory,
  type IntegrationKind,
  type IntegrationScope,
  type ManagedIntegration,
  type McpDefinition,
  type NativeBinding,
  type NativeIntegration,
  type SyncDirection,
  type SyncPreview,
} from '../shared/integration-library';
import {
  assertName,
  configEntries,
  convertNativeOptions,
  decodeNative,
  digest,
  encodeNative,
  isMap,
  mergeDefinition,
  nativeExtras,
  nativeLocations,
  validateDefinition,
  valueHash,
  type NativeLocation,
} from './native-integrations';
import {
  checkedPath,
  ensureReadablePath,
  editNativeConfig,
  missing,
  readText,
  replaceText,
  within,
} from './integration-files';
import {
  existingPackage,
  inspectPackage,
  skillResourcePage,
  recoverPackageSwap,
  replacePackage,
  stagePackage,
  type SkillPackage,
} from './portable-skill';

interface Binding {
  manualOnly?: boolean;
  reported?: boolean;
  folderApproved?: boolean;
  needsComparison?: boolean;
  cli: AgentId;
  scope: IntegrationScope;
  workspace?: string;
  file: string;
  keys: string[];
  name: string;
  itemRevision: string;
  nativeRevision: string;
}
interface Item {
  id: string;
  kind: IntegrationKind;
  name: string;
  workspace?: string;
  origin: string;
  description: string;
  revision: string;
  skillAccess?: SkillAccess;
  userInvocableOnly?: boolean;
  sealed?: string;
  transport?: McpDefinition['transport'];
  extensions?: { cli: AgentId; keys: string[]; sealed: string };
  bindings: Binding[];
}
interface Catalog {
  version: 1;
  items: Item[];
}
interface Choice {
  sourceDirectory?: string;
  folderApproved?: boolean;
  location: NativeLocation;
  name: string;
}
interface Plan extends Choice {
  item: string;
  workspace: string;
  revision: string;
  before: string | null;
  direction: SyncDirection;
  confirmFolder?: string;
}
interface LibraryOptions {
  directory: string;
  home?: string;
  env?: NodeJS.ProcessEnv;
  encrypt: (value: string) => Promise<string>;
  decrypt: (value: string) => Promise<string>;
}
const hidden = '••••••••';
const hashKey = (key: string) =>
  /token|password|passphrase|secret|auth|api[-_]?key|credential|cookie/i.test(key);
const variable = /\$\{[A-Za-z_]\w*\}/;
const credential = (key: string, value: string) =>
  Boolean(
    value &&
    !/^(?:Bearer )?\$\{[A-Za-z_]\w*\}$/.test(value) &&
    (hashKey(key) || /(?:sk-|ghp_|xox[bap]-|eyJ)[a-zA-Z0-9_-]{10,}/.test(value)),
  );
function redactDefinition(d: McpDefinition): McpDefinition {
  const mask = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).map(([k, v]) => [k, credential(k, v) ? hidden : v]));
  if (d.transport === 'http')
    return {
      ...d,
      url: /[?&](?:token|key|signature|sig|auth|secret)=/i.test(d.url) ? hidden : d.url,
      headers: mask(d.headers),
    };
  return {
    ...d,
    env: mask(d.env),
    args: d.args.map((v, i) =>
      credential(i ? d.args[i - 1] : '', v) ||
      credential(v.split('=')[0], v.includes('=') ? v.split('=').slice(1).join('=') : '')
        ? hidden
        : v,
    ),
  };
}
function displayField(name: string, value: unknown): string {
  if (value === undefined) return '—';
  if (name === 'command' && typeof value === 'string') return value;
  if (name === 'url' || name === 'httpUrl') {
    try {
      const url = new URL(String(value));
      for (const k of [...url.searchParams.keys()]) url.searchParams.set(k, hidden);
      url.hash = '';
      return url.toString();
    } catch {
      return hidden;
    }
  }
  if (name === 'args' || (name === 'command' && Array.isArray(value))) {
    if (!Array.isArray(value)) return hidden;
    const masked = redactDefinition({
      transport: 'stdio',
      command: '',
      args: value.map(String),
      env: {},
    });
    return masked.transport === 'stdio' ? JSON.stringify(masked.args) : hidden;
  }
  if (isMap(value))
    return (
      Object.entries(value)
        .map(
          ([k, v]) =>
            k + '=' + (typeof v === 'string' && variable.test(v) && !credential(k, v) ? v : hidden),
        )
        .join('，') || '空'
    );
  if (
    name === 'type' ||
    name === 'transport' ||
    name === 'enabled' ||
    name === 'cwd' ||
    name === 'bearer_token_env_var' ||
    name === 'bearerTokenEnvVar'
  )
    return String(value);
  return hidden;
}
function restoreHidden(value: unknown, old: unknown): unknown {
  if (value === hidden) {
    if (typeof old !== 'string') throw new Error('请重新填写凭据或环境变量引用');
    return old;
  }
  if (Array.isArray(value))
    return value.map((v, i) => restoreHidden(v, Array.isArray(old) ? old[i] : undefined));
  if (isMap(value))
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, restoreHidden(v, isMap(old) ? old[k] : undefined)]),
    );
  return value;
}
function scope(v: unknown): IntegrationScope {
  if (v !== 'project' && v !== 'user') throw new Error('请选择项目或用户范围');
  return v;
}
function kind(v: unknown): IntegrationKind {
  if (v !== 'mcp' && v !== 'skill') throw new Error('条目类型无效');
  return v;
}
const sameKeys = (a: string[], b: string[]) =>
  a.length === b.length && a.every((k, i) => k === b[i]);
const manualOnly = (i:Item) => Boolean(i.userInvocableOnly || i.bindings.some(b=>b.manualOnly));
const itemScope = (i: Item): IntegrationScope => (i.workspace ? 'project' : 'user');
const visible = (i: { workspace?: string }, workspace: string) =>
  !i.workspace || i.workspace === workspace;
const filename = (k: IntegrationKind, c: Choice) =>
  k === 'skill' ? (c.sourceDirectory ?? path.join(c.location.skills, c.name)) : c.location.file;
const candidateId = (k: IntegrationKind, c: Choice) =>
  digest(
    JSON.stringify([
      k,
      c.location.cli,
      c.location.scope,
      filename(k, c),
      k === 'mcp' ? c.location.keys : [],
      c.name,
    ]),
  );
const bound = (k: IntegrationKind, b: Binding, c: Choice) =>
  b.cli === c.location.cli &&
  b.scope === c.location.scope &&
  b.file === filename(k, c) &&
  (k === 'skill' || sameKeys(b.keys, c.location.keys)) &&
  b.name === c.name;
interface Snapshot {
  hash: string | null;
  raw?: unknown;
  contents?: string | null;
  pkg?: SkillPackage;
}

export class IntegrationLibrary {
  private plans = new Map<string, Plan>();
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private options: LibraryOptions) {}
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const locked = async () => {
      await mkdir(this.options.directory, { recursive: true, mode: 0o700 });
      const release = await lock(this.options.directory, {
        retries: { retries: 15, minTimeout: 50, maxTimeout: 350 },
      });
      try {
        await recoverPackageSwap(this.swapJournal);
        await this.recoverSync();
        return await fn();
      } finally {
        await release();
      }
    };
    const p = this.pending.then(locked, locked);
    this.pending = p.catch(() => {});
    return p;
  }
  private get swapJournal() {
    return path.join(this.options.directory, 'package-swap.json');
  }
  private get syncJournal() {
    return path.join(this.options.directory, 'sync.json');
  }
  private get file() {
    return path.join(this.options.directory, 'library.json');
  }
  private async load() {
    const raw = await readText(this.file);
    const data: Catalog = raw === null ? { version: 1, items: [] } : JSON.parse(raw);
    if (
      data.version !== 1 ||
      !Array.isArray(data.items) ||
      data.items.some(
        (i) =>
          !i ||
          !/^[a-f0-9-]{36}$/.test(i.id) ||
          !/^[a-f0-9]{64}$/.test(i.revision) ||
          !['mcp', 'skill'].includes(i.kind) ||
          !Array.isArray(i.bindings) ||
          i.bindings.some(
            (b) =>
              !b ||
              typeof b.name !== 'string' ||
              !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(b.name) ||
              !Array.isArray(b.keys),
          ),
      )
    )
      throw new Error('无法读取集成资料库');
    return { raw, data };
  }
  private async save(s: Awaited<ReturnType<IntegrationLibrary['load']>>) {
    await replaceText(this.file, s.raw, JSON.stringify(s.data, null, 2) + '\n');
  }
  private async recoverSync() {
    const raw = await readText(this.syncJournal);
    if (!raw) return;
    const receipt = JSON.parse(raw) as {
      workspace: string;
      binding: Binding;
      kind: IntegrationKind;
      before: string | null;
      after: string | null;
      catalogBefore: string;
      catalogAfter: string;
    };
    const catalog = await readText(this.file),
      stamp = digest(catalog ?? '');
    if (stamp === digest(receipt.catalogAfter)) {
      await rm(this.syncJournal);
      return;
    }
    if (stamp !== receipt.catalogBefore) throw new Error('资料库在同步期间已变化，请核对恢复记录');
    const choice = this.locate(receipt.workspace, receipt.kind, receipt.binding);
    if (!choice) throw new Error('同步目标已移动，无法自动回读');
    const native = await this.snapshot(receipt.kind, choice).catch(() => undefined);
    if (native && native.hash === receipt.after)
      await replaceText(this.file, catalog, receipt.catalogAfter);
    // A different native revision belongs to the user. The prior catalog remains the comparison base.
    await rm(this.syncJournal);
  }
  async recover() {
    if ((await readText(this.swapJournal)) || (await readText(this.syncJournal)))
      await this.run(async () => {});
  }
  private locations(ws: string, k: IntegrationKind = 'mcp') {
    const home = this.options.home ?? homedir();
    const locations = nativeLocations(ws, home, this.options.env ?? process.env);
    if (k === 'mcp') return locations;
    const aliases = locations
      .filter((l) => ['pi', 'kimi', 'opencode', 'gemini', 'cursor'].includes(l.cli))
      .map((l) => ({
        ...l,
        skills: path.join(l.scope === 'project' ? ws : home, '.agents/skills'),
      }));
    return locations.concat(aliases);
  }
  private packagePath(item: Item) {
    return path.join(this.options.directory, 'packages', item.id, item.revision);
  }
  private item(c: Catalog, workspace: string, id: unknown): Item {
    const item = c.items.find((i) => i.id === id && visible(i, workspace));
    if (!item) throw new Error('条目已移除或项目已切换');
    return item;
  }
  private async definition(item: Item): Promise<McpDefinition> {
    if (item.kind !== 'mcp' || !item.sealed) throw new Error('无法读取 MCP 定义');
    return validateDefinition(JSON.parse(await this.options.decrypt(item.sealed)));
  }
  private async setDefinition(item: Item, d: McpDefinition) {
    item.sealed = await this.options.encrypt(JSON.stringify(d));
    item.revision = valueHash(d);
    item.transport = d.transport;
    item.description =
      d.transport === 'http'
        ? new URL(d.url.replace(/\$\{[^}]+\}/g, 'variable')).host
        : path.basename(d.command);
  }
  private async setPackage(item: Item, pkg: SkillPackage) {
    if (pkg.name !== item.name) throw new Error('Skill 包名称与现有条目不同');
    item.revision = pkg.revision;
    item.description = pkg.description;
    item.userInvocableOnly = pkg.userInvocableOnly;
    if (manualOnly(item) && item.skillAccess === 'enabled') item.skillAccess = 'manual';
    const dest = this.packagePath(item);
    if ((await existingPackage(dest))?.revision === pkg.revision) return;
    const stage = await stagePackage(pkg, path.dirname(dest));
    try {
      await rename(stage, dest);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  private async importDefinition(item: Item, cli: AgentId, raw: unknown) {
    await this.setDefinition(item, decodeNative(cli, raw, true));
    const extra = nativeExtras(raw),
      keys = Object.keys(extra);
    item.extensions = keys.length
      ? { cli, keys, sealed: await this.options.encrypt(JSON.stringify(extra)) }
      : undefined;
  }
  private async nativeDefinition(item: Item, cli: AgentId, local: McpDefinition) {
    const extra = item.extensions;
    const options = extra
      ? convertNativeOptions(extra.cli, cli, JSON.parse(await this.options.decrypt(extra.sealed)))
      : {};
    return { ...encodeNative(cli, local), ...options };
  }
  private newItem(
    c: Catalog,
    ws: string,
    k: IntegrationKind,
    name: string,
    s: IntegrationScope,
    origin: string,
  ): Item {
    if (
      c.items.some(
        (i) =>
          i.kind === k && i.name === name && i.workspace === (s === 'project' ? ws : undefined),
      )
    )
      throw new Error('此范围已有同名条目');
    const item: Item = {
      id: randomUUID(),
      kind: k,
      name,
      origin,
      workspace: s === 'project' ? ws : undefined,
      description: '',
      revision: '',
      bindings: [],
    };
    c.items.push(item);
    return item;
  }
  async mcpRevisions(ws: string) {
    const { data } = await this.load();
    return new Map(
      data.items.filter((i) => i.kind === 'mcp' && visible(i, ws)).map((i) => [i.id, i.revision]),
    );
  }
  async managedMcp(ws: string) {
    const { data } = await this.load();
    return Promise.all(
      data.items
        .filter((i) => i.kind === 'mcp' && visible(i, ws))
        .map(async (i) => ({
          id: i.id,
          name: i.name,
          scope: itemScope(i),
          transport: i.transport ?? (await this.definition(i)).transport,
          definition: () => this.definition(i),
          nativeCli: i.extensions?.cli,
          nativeConfig: i.extensions
            ? async () => this.nativeDefinition(i, i.extensions!.cli, await this.definition(i))
            : undefined,
        })),
    );
  }
  async managedSkills(ws: string): Promise<WorkspaceSkill[]> {
    const { data } = await this.load();
    return Promise.all(
      data.items
        .filter((i) => i.kind === 'skill' && visible(i, ws))
        .sort((a, b) => Number(!!a.workspace) - Number(!!b.workspace))
        .map(async (i) => {
          const pkg = this.packagePath(i);
          const entry = path.join(pkg, 'SKILL.md');
          const result: WorkspaceSkill = {
            name: i.name,
            description: i.description,
            source: 'athena',
            libraryId: i.id,
            access: i.skillAccess ?? 'manual',
            libraryScope: itemScope(i),
            packagePath: pkg,
            entryPath: entry,
            availability: 'usable',
            diagnostics: [],
          };
          try {
            const contents = await readFile(entry);
            result.contentHash = digest(contents);
            result.userInvocableOnly =
              manualOnly(i) || skillMetadata(contents.toString('utf8'))?.userInvocableOnly;
            if (i.skillAccess === 'disabled') {
              result.availability = 'unavailable';
              result.diagnostics.push({ code: 'disabled', message: '此 Skill 已在 Athena 中停用' });
            }
          } catch {
            result.availability = 'unavailable';
            result.diagnostics.push({
              code: 'unreadable-entry',
              message: '资料库中的 Skill 入口无法读取',
            });
          }
          return result;
        }),
    );
  }
  setSkillAccess(ws: string, input: Record<string, unknown>) {
    return this.run(async () => {
      const state = await this.load(),
        item = this.item(state.data, ws, input.id);
      const mode = input.access;
      if (item.kind !== 'skill' || !['enabled', 'manual', 'disabled'].includes(String(mode)))
        throw new Error('Skill 使用方式无效');
      if (item.revision !== input.revision || (item.skillAccess ?? 'manual') !== input.previous)
        throw new Error('Skill 已变化，请刷新后重试');
      if (mode === 'enabled') {
        const pkg = await inspectPackage(this.packagePath(item));
        if (pkg.revision !== item.revision) throw new Error('包内容已变化，请先更新 Skill');
        if (pkg.userInvocableOnly || manualOnly(item))
          throw new Error('此 Skill 只能由用户手动选择');
      }
      item.skillAccess = mode as SkillAccess;
      await this.save(state);
      return item.id;
    });
  }
  private async candidates(ws: string, k: IntegrationKind) {
    const map = new Map<string, Choice>();
    const sources: NativeIntegration[] = [];
    const diagnostics: string[] = [];
    const roots = new Set<string>();
    for (const loc of this.locations(ws, k)) {
      if (k === 'skill' && roots.has(loc.skills)) continue;
      roots.add(loc.skills);
      try {
        if (k === 'mcp') await ensureReadablePath(loc.root, loc.file);
        const entries = k === 'mcp' ? configEntries(loc, (await readText(loc.file)) ?? '') : {};
        const names =
          k === 'skill'
            ? (await readdir(loc.skills, { withFileTypes: true }))
                .filter((e) => (e.isDirectory() || e.isSymbolicLink()) && !e.name.startsWith('.'))
                .map((e) => e.name)
            : Object.keys(entries);
        for (const name of names) {
          if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name)) continue;
          const c = { location: loc, name };
          const id = candidateId(k, c);
          let problem: string | undefined;
          if (k === 'mcp') {
            try {
              decodeNative(loc.cli, entries[name], true);
            } catch (e) {
              problem = e instanceof Error ? e.message : '原生配置无法转换';
            }
          } else {
            try {
              await realpath(path.join(filename(k, c), 'SKILL.md'));
            } catch {
              continue;
            }
          }
          map.set(id, c);
          sources.push({
            id,
            cli: loc.cli,
            scope: loc.scope,
            kind: k,
            name,
            location: filename(k, c),
            problem,
            requirement:
              k === 'mcp'
                ? Object.keys(nativeExtras(entries[name])).join('、') || undefined
                : undefined,
          });
        }
      } catch (e) {
        if (!missing(e))
          diagnostics.push(
            integrationTargets[loc.cli] +
              ' · ' +
              (k === 'skill' ? loc.skills : loc.file) +
              ' 无法读取',
          );
      }
    }
    return { map, sources, diagnostics };
  }
  private async snapshot(k: IntegrationKind, c: Choice): Promise<Snapshot> {
    if (k === 'skill') {
      const where = filename(k, c);
      const home = this.options.home ?? homedir();
      const root =
        c.location.scope === 'project'
          ? c.location.workspace
          : within(home, where)
            ? home
            : path.dirname(c.location.skills);
      await ensureReadablePath(root, where);
      if (c.sourceDirectory) {
        try {
          if ((await realpath(where)) !== c.sourceDirectory)
            throw new Error('来源文件夹已移动，请重新绑定');
        } catch (e) {
          if (missing(e)) return { hash: null };
          throw e;
        }
      }
      const pkg = await existingPackage(where);
      return { hash: pkg?.revision ?? null, pkg };
    }
    await ensureReadablePath(c.location.root, c.location.file);
    const contents = await readText(c.location.file);
    const entries = configEntries(c.location, contents ?? '');
    const raw = Object.hasOwn(entries, c.name) ? entries[c.name] : undefined;
    return { hash: raw === undefined ? null : valueHash(raw), raw, contents };
  }
  private locate(ws: string, k: IntegrationKind, b: Binding): Choice | undefined {
    const locations = this.locations(ws, k);
    if (k === 'skill' && b.reported && path.isAbsolute(b.file)) {
      const base = locations.find((l) => l.cli === b.cli && l.scope === b.scope);
      if (!base) return;
      return {
        location: { ...base, skills: path.dirname(b.file) },
        name: b.name,
        sourceDirectory: b.file,
        folderApproved: b.folderApproved,
      };
    }
    const location = locations.find((l) => bound(k, b, { location: l, name: b.name }));
    return location ? { location, name: b.name } : undefined;
  }
  async inventory(ws: string, type: unknown): Promise<IntegrationInventory> {
    await this.recover();
    const k = kind(type),
      { data } = await this.load(),
      candidates = await this.candidates(ws, k);
    const items: ManagedIntegration[] = await Promise.all(
      data.items
        .filter((i) => i.kind === k && visible(i, ws))
        .map(async (i) => ({
          id: i.id,
          kind: k,
          name: i.name,
          scope: itemScope(i),
          revision: i.revision,
          origin: i.origin,
          ...(k === 'skill'
            ? { skillAccess: i.skillAccess ?? 'manual', userInvocableOnly: manualOnly(i) }
            : {}),
          description: i.description,
          nativeRequirement: i.extensions
            ? integrationTargets[i.extensions.cli] + ' · ' + i.extensions.keys.join('、')
            : undefined,
          bindings: await Promise.all(
            i.bindings
              .filter((b) => visible(b, ws))
              .map(async (b): Promise<NativeBinding> => {
                const view = { cli: b.cli, scope: b.scope, location: b.file, reported: b.reported };
                try {
                  const c = this.locate(ws, k, b);
                  if (!c) throw new Error('来源路径已改变');
                  const { hash } = await this.snapshot(k, c);
                  const local = b.itemRevision !== i.revision,
                    native = b.nativeRevision !== hash;
                  return {
                    ...view,
                    status:
                      k === 'skill' && hash === i.revision
                        ? 'synced'
                        : (local && native) || (b.needsComparison && hash !== i.revision)
                          ? 'conflict'
                          : hash === null
                            ? 'missing'
                            : local
                              ? 'local-changed'
                              : native
                                ? 'native-changed'
                                : 'synced',
                  };
                } catch (e) {
                  return {
                    ...view,
                    status: 'unreadable',
                    reason: e instanceof Error ? e.message : '读取失败',
                  };
                }
              }),
          ),
        })),
    );
    return { items, sources: candidates.sources, diagnostics: candidates.diagnostics };
  }
  async checkBinding(ws: string, input: Record<string, unknown>, executable: string | undefined) {
    const { data } = await this.load();
    const item = this.item(data, ws, input.id);
    const link = item.bindings.find(
      (b) =>
        b.cli === input.cli &&
        b.scope === input.scope &&
        b.file === input.location &&
        visible(b, ws),
    );
    if (!link) throw new Error('未找到已绑定的条目');
    const choice = this.locate(ws, item.kind, link);
    if (!choice) throw new Error('配置路径已变化');
    const snapshot = await this.snapshot(item.kind, choice);

    if (item.kind === 'skill') {
      const pkg = snapshot.pkg;
      if (!pkg || pkg.name !== item.name || pkg.revision !== item.revision)
        throw new Error('目标 Skill 包与资料库不一致');
      return (
        '已核对 SKILL.md 和完整包（' +
        Object.values(pkg.files).filter((f) => f !== 'dir').length +
        ' 个文件）'
      );
    }
    if (snapshot.hash !== link.nativeRevision || item.revision !== link.itemRevision)
      throw new Error('内容已变化，请先核对差异');
    return checkNativeMcp(
      link.cli,
      executable,
      ws,
      link.name,
      snapshot.raw,
      link.scope,
      link.keys[0] === 'projects',
    );
  }
  async editDefinition(ws: string, id: unknown) {
    const { data } = await this.load();
    return redactDefinition(await this.definition(this.item(data, ws, id)));
  }
  saveMcp(ws: string, input: Record<string, unknown>) {
    return this.run(async () => {
      const s = await this.load();
      const item = input.id
        ? this.item(s.data, ws, input.id)
        : this.newItem(s.data, ws, 'mcp', assertName(input.name), scope(input.scope), 'Athena');
      if (item.kind !== 'mcp' || (input.id && item.revision !== input.revision))
        throw new Error('定义已变化，请重新打开编辑器');
      const previous = input.id ? await this.definition(item) : undefined;
      await this.setDefinition(item, validateDefinition(restoreHidden(input.definition, previous)));
      await this.save(s);
      return item.id;
    });
  }
  addSkill(
    ws: string,
    directory: string,
    which: unknown,
    id?: unknown,
    revision?: unknown,
    provider?: AgentId,
    providerManualOnly?: boolean,
  ) {
    return this.run(async () => {
      const pkg = await inspectPackage(directory),
        s = await this.load();
      let source: Choice | undefined;
      if (!id) {
        const locations = this.locations(ws, 'skill'),
          root = path.dirname(path.resolve(directory)),
          nativeName = path.basename(directory);
        const native = locations.find(
          (l) => (!provider || l.cli === provider) && l.skills === root,
        );
        if (native && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(nativeName))
          source = { location: native, name: nativeName };
        else if (provider) {
          const sourceScope = within(await realpath(ws), pkg.directory) ? 'project' : 'user';
          const base = locations.find((l) => l.cli === provider && l.scope === sourceScope)!;
          source = {
            location: { ...base, skills: path.dirname(pkg.directory) },
            name: pkg.name,
            sourceDirectory: pkg.directory,
          };
        }
        if (source)
          return this.importSkillPackage(s, ws, scope(which), source, pkg, providerManualOnly);
      }
      const item = id
        ? this.item(s.data, ws, id)
        : this.newItem(
            s.data,
            ws,
            'skill',
            assertName(pkg.name),
            scope(which),
            'Athena · ' + pkg.directory,
          );
      if (item.kind !== 'skill' || (id && item.revision !== revision))
        throw new Error('Skill 已变化，请刷新后重试');
      await this.setPackage(item, pkg);
      await this.save(s);
      return item.id;
    });
  }
  async skillFiles(ws: string, id: unknown, offset: unknown) {
    const { data } = await this.load(),
      item = this.item(data, ws, id);
    if (item.kind !== 'skill') throw new Error('条目不是 Skill');
    return skillResourcePage(this.packagePath(item), offset);
  }
  async skillEntry(ws: string, id: unknown) {
    const { data } = await this.load(),
      i = this.item(data, ws, id);
    if (i.kind !== 'skill') throw new Error('条目不是 Skill');
    return readFile(path.join(this.packagePath(i), 'SKILL.md'), 'utf8');
  }
  saveSkillEntry(ws: string, input: Record<string, unknown>) {
    return this.run(async () => {
      const s = await this.load(),
        old = input.id ? this.item(s.data, ws, input.id) : undefined;
      if (old && (old.kind !== 'skill' || old.revision !== input.revision))
        throw new Error('Skill 已变化，请刷新后再编辑');
      const name = old?.name ?? assertName(input.name);
      if (
        !old &&
        (typeof input.description !== 'string' ||
          !input.description.trim() ||
          typeof input.instructions !== 'string' ||
          !input.instructions.trim())
      )
        throw new Error('请填写用途和指引');
      const content = old
        ? input.content
        : '---\n' +
          yaml({ name, description: input.description }) +
          '---\n\n' +
          input.instructions +
          '\n';
      if (typeof content !== 'string' || Buffer.byteLength(content) > 1024 * 1024)
        throw new Error('Skill 入口格式或长度不正确');
      const tmp = old
        ? await stagePackage(await inspectPackage(this.packagePath(old)), this.options.directory)
        : await mkdtemp(path.join(this.options.directory, '.skill-edit-'));
      try {
        const entry = path.join(tmp, 'SKILL.md');
        await rm(entry, { force: true });
        await writeFile(entry, content, { mode: 0o600 });
        const pkg = await inspectPackage(tmp),
          item = old ?? this.newItem(s.data, ws, 'skill', name, scope(input.scope), 'Athena');
        await this.setPackage(item, pkg);
        await this.save(s);
        return item.id;
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });
  }
  private attach(item: Item, c: Choice, ws: string, hash: string, manualInvocation?:boolean) {
    const prior=item.bindings.find(b=>bound(item.kind,b,c));
    const link: Binding = {
      manualOnly:manualInvocation??prior?.manualOnly,
      cli: c.location.cli,
      ...(c.sourceDirectory ? { reported: true, folderApproved: c.folderApproved } : {}),
      scope: c.location.scope,
      workspace: c.location.scope === 'project' ? ws : undefined,
      file: filename(item.kind, c),
      keys: c.location.keys,
      name: c.name,
      itemRevision: item.revision,
      nativeRevision: hash,
    };
    item.bindings = item.bindings.filter((b) => !bound(item.kind, b, c));
    item.bindings.push(link);
    if(link.manualOnly && item.skillAccess==='enabled')item.skillAccess='manual';
    return link;
  }
  private async importSkillPackage(
    state: Awaited<ReturnType<IntegrationLibrary['load']>>,
    ws: string,
    which: IntegrationScope,
    source: Choice,
    pkg: SkillPackage,
    providerManualOnly?: boolean,
  ) {
    const existing = state.data.items.find(
      (i) =>
        i.kind === 'skill' &&
        i.name === pkg.name &&
        i.workspace === (which === 'project' ? ws : undefined),
    );
    const item =
      existing ??
      this.newItem(
        state.data,
        ws,
        'skill',
        assertName(pkg.name),
        which,
        integrationTargets[source.location.cli],
      );
    if (!existing) await this.setPackage(item, pkg);
    if (item.revision !== pkg.revision) {
      const prior = item.bindings.find((b) => bound('skill', b, source));
      if (!prior) {
        const link = this.attach(item, source, ws, pkg.revision,providerManualOnly);
        link.needsComparison = true;
      }
      if(prior && providerManualOnly!==undefined){
        prior.manualOnly=providerManualOnly;
        if(providerManualOnly && item.skillAccess==='enabled')item.skillAccess='manual';
      }
      if (!prior || providerManualOnly!==undefined) await this.save(state);
      return {
        id: item.id,
        compare: {
          cli: source.location.cli,
          scope: source.location.scope,
          location: filename('skill', source),
          reported: Boolean(source.sourceDirectory),
        },
      };
    }
    const prior = item.bindings.find((b) => bound('skill', b, source));
    this.attach(item, { ...source, folderApproved: prior?.folderApproved }, ws, pkg.revision,providerManualOnly);
    await this.save(state);
    return item.id;
  }
  importNative(ws: string, input: Record<string, unknown>) {
    return this.run(async () => {
      const k = kind(input.kind);
      const c = (await this.candidates(ws, k)).map.get(String(input.source));
      if (!c) throw new Error('原生条目已变化，请刷新列表');
      const snap = await this.snapshot(k, c);
      if (!snap.hash) throw new Error('原生条目已移除');
      const s = await this.load();
      if (k === 'skill') return this.importSkillPackage(s, ws, scope(input.scope), c, snap.pkg!);
      const item = this.newItem(
        s.data,
        ws,
        k,
        assertName(snap.pkg?.name ?? input.name ?? c.name),
        scope(input.scope),
        integrationTargets[c.location.cli],
      );
      await this.importDefinition(item, c.location.cli, snap.raw);
      this.attach(item, c, ws, snap.hash);
      await this.save(s);
      return item.id;
    });
  }
  private async target(ws: string, i: Item, input: Record<string, unknown>): Promise<Choice> {
    const cli = input.cli as AgentId;
    if (!Object.hasOwn(integrationTargets, cli)) throw new Error('目标 CLI 不受支持');
    const s = scope(input.scope);
    const bindings = i.bindings.filter((b) => b.cli === cli && b.scope === s && visible(b, ws));
    const link = input.location
      ? bindings.find((b) => b.file === input.location)
      : bindings.find((b) => !b.reported);
    if (input.location && !link) throw new Error('来源绑定已变化，请刷新');
    if (link) {
      const c = this.locate(ws, i.kind, link);
      if (!c) throw new Error('绑定路径已改变');
      return c;
    }
    const locations = this.locations(ws, i.kind).filter((l) => l.cli === cli && l.scope === s);
    const preferred = i.kind === 'skill' && cli === 'gemini' ? [...locations].reverse() : locations;
    for (const location of preferred) {
      const c = { location, name: i.name };
      if ((await this.snapshot(i.kind, c)).hash !== null) return c;
    }
    return { location: locations[0], name: i.name };
  }
  async preview(ws: string, input: Record<string, unknown>): Promise<SyncPreview> {
    const { data } = await this.load();
    const i = this.item(data, ws, input.id);
    const direction = input.direction;
    if (direction !== 'push' && direction !== 'pull' && direction !== 'remove')
      throw new Error('同步方向无效');
    const c = await this.target(ws, i, input),
      snap = await this.snapshot(i.kind, c);
    const binding = i.bindings.find((b) => bound(i.kind, b, c));
    if (direction === 'remove' && c.sourceDirectory)
      throw new Error('此目录是原始来源，只允许同步或回读');
    if (direction === 'remove' && !binding) throw new Error('仅可移除已绑定的原生条目');
    if (direction === 'pull' && !snap.hash) throw new Error('目标条目不存在');
    if (
      snap.pkg?.hasGitMetadata &&
      direction !== 'pull' &&
      (direction === 'remove' || snap.hash !== i.revision)
    )
      throw new Error('此包包含 Git 元数据，请从原包回读，或同步到独立的 CLI 安装目录');
    let changes: string[] = [];
    let fields: SyncPreview['fields'];
    let notice: string | undefined;
    if (i.kind === 'skill') {
      const local = await inspectPackage(this.packagePath(i));
      const from = direction === 'pull' ? local.files : (snap.pkg?.files ?? {});
      const to = direction === 'remove' ? {} : direction === 'pull' ? snap.pkg!.files : local.files;
      changes = Object.keys({ ...from, ...to })
        .filter((k) => from[k] !== to[k])
        .map((k) => (!Object.hasOwn(to, k) ? '− ' : !Object.hasOwn(from, k) ? '+ ' : '~ ') + k);
      if (c.location.skills.endsWith(path.join('.agents', 'skills'))) {
        notice = '这是共享 Skill 目录，其他支持此目录的 CLI 也会读取同一份包。';
      }
      if (direction === 'push' && c.location.cli !== 'claude') {
        const entry = await readFile(path.join(local.directory, 'SKILL.md'), 'utf8');
        if (/^(?:allowed-tools|context|agent|hooks|disable-model-invocation):/m.test(entry))
          notice = (notice ?? '') + '此 Skill 含原生扩展字段，请核对目标 CLI 的工具与权限。';
      }
    } else {
      const local = await this.definition(i);
      const from = direction === 'pull' ? local : snap.raw;
      let to: unknown;
      if (direction === 'pull') {
        to = decodeNative(c.location.cli, snap.raw, true);
        const keys = Object.keys(nativeExtras(snap.raw));
        if (keys.length)
          notice = '将保留 ' + integrationTargets[c.location.cli] + ' 专属设置：' + keys.join('、');
      }
      if (direction === 'push') {
        if (valueHash(redactDefinition(local)) !== valueHash(local))
          throw new Error('定义含固定凭据，请先在编辑器中改用环境变量引用再同步');
        const converted = await this.nativeDefinition(i, c.location.cli, local);
        const extra = nativeExtras(converted);
        const secret = (v: unknown, key = ''): boolean =>
          typeof v === 'string'
            ? credential(key, v)
            : isMap(v)
              ? Object.entries(v).some(([k, x]) => secret(x, k))
              : Array.isArray(v)
                ? v.some((x) => secret(x, key))
                : false;
        if (secret(extra) && valueHash(extra) !== valueHash(nativeExtras(snap.raw)))
          throw new Error('专属设置包含固定凭据，请在原生 CLI 中配置认证');
        to = mergeDefinition(snap.raw, converted);
        if (
          c.location.scope === 'project' &&
          ['claude', 'kimi', 'pi', 'codex'].includes(c.location.cli)
        )
          notice = '原生 CLI 首次使用此项目时可能要求批准或信任。';
      }
      const a = isMap(from) ? from : {},
        b = isMap(to) ? to : {};
      const keys = Object.keys({ ...a, ...b }).filter(
        (k) => !Object.hasOwn(a, k) || !Object.hasOwn(b, k) || valueHash(a[k]) !== valueHash(b[k]),
      );
      changes = keys.map(
        (k) => (!Object.hasOwn(b, k) ? '− ' : !Object.hasOwn(a, k) ? '+ ' : '~ ') + k,
      );
      fields = keys.map((k) => ({
        name: k,
        before: displayField(k, a[k]),
        after: displayField(k, b[k]),
      }));
    }
    const token = randomUUID();
    if (this.plans.size >= 100) this.plans.delete(this.plans.keys().next().value!);
    const confirmFolder =
      c.sourceDirectory && !c.folderApproved && direction === 'push' && changes.length
        ? c.sourceDirectory
        : undefined;
    this.plans.set(token, {
      confirmFolder,
      ...c,
      item: i.id,
      workspace: ws,
      revision: i.revision,
      before: snap.hash,
      direction,
    });
    return {
      token,
      direction,
      cli: c.location.cli,
      scope: c.location.scope,
      location: filename(i.kind, c),
      conflict: Boolean(
        changes.length &&
        snap.hash &&
        (!binding ||
          binding.needsComparison ||
          (binding.nativeRevision !== snap.hash &&
            (direction !== 'pull' || binding.itemRevision !== i.revision)) ||
          (direction === 'pull' && binding.itemRevision !== i.revision)),
      ),
      changes,
      fields,
      notice: confirmFolder ? '首次回写此自定义目录时，请选定原文件夹。' : notice,
    };
  }
  confirmationFolder(ws: string, token: unknown) {
    const plan = this.plans.get(String(token));
    return plan?.workspace === ws ? plan.confirmFolder : undefined;
  }
  apply(ws: string, token: unknown, pickedFolder?: string) {
    return this.run(async () => {
      const plan = this.plans.get(String(token));
      this.plans.delete(String(token));
      if (!plan || plan.workspace !== ws) throw new Error('预览已失效，请重新确认');
      const s = await this.load(),
        i = this.item(s.data, ws, plan.item),
        snap = await this.snapshot(i.kind, plan);
      if (plan.revision !== i.revision || snap.hash !== plan.before)
        throw new Error('内容已变化，请刷新差异后重新确认');
      if (plan.confirmFolder) {
        if (!pickedFolder || (await realpath(pickedFolder)) !== plan.confirmFolder)
          throw new Error('请选择预览中的原始 Skill 目录');
        plan.folderApproved = true;
      }
      const dest = filename(i.kind, plan);
      if (plan.direction === 'pull') {
        if (i.kind === 'skill') await this.setPackage(i, snap.pkg!);
        else await this.importDefinition(i, plan.location.cli, snap.raw);
        this.attach(i, plan, ws, snap.hash!);
        await this.save(s);
        return i.id;
      }
      const root =
        i.kind === 'skill'
          ? plan.location.scope === 'project'
            ? ws
            : within(this.options.home ?? homedir(), dest)
              ? (this.options.home ?? homedir())
              : path.dirname(plan.location.skills)
          : plan.location.root;
      const remove = plan.direction === 'remove';
      const pkg =
        !remove && i.kind === 'skill' ? await inspectPackage(this.packagePath(i)) : undefined;
      const raw =
        !remove && i.kind === 'mcp'
          ? mergeDefinition(
              snap.raw,
              await this.nativeDefinition(i, plan.location.cli, await this.definition(i)),
            )
          : undefined;
      const hash = remove ? null : (pkg?.revision ?? valueHash(raw));
      if (hash !== snap.hash)
        await checkedPath(plan.sourceDirectory ? await realpath(root) : root, dest);
      const binding: Binding = {
        cli: plan.location.cli,
        ...(plan.sourceDirectory ? { reported: true, folderApproved: plan.folderApproved } : {}),
        scope: plan.location.scope,
        workspace: plan.location.scope === 'project' ? ws : undefined,
        file: dest,
        keys: plan.location.keys,
        name: plan.name,
        itemRevision: i.revision,
        nativeRevision: snap.hash ?? '',
      };
      if (hash !== null) this.attach(i, plan, ws, hash);
      else i.bindings = i.bindings.filter((b) => !bound(i.kind, b, plan));
      const nextCatalog = JSON.stringify(s.data, null, 2) + '\n';
      await replaceText(
        this.syncJournal,
        null,
        JSON.stringify({
          workspace: ws,
          kind: i.kind,
          binding,
          before: snap.hash,
          after: hash,
          catalogBefore: digest(s.raw ?? ''),
          catalogAfter: nextCatalog,
        }),
      );
      if (hash !== snap.hash) {
        if (i.kind === 'skill') await replacePackage(dest, snap.hash, this.swapJournal, pkg);
        else
          await replaceText(
            dest,
            snap.contents ?? null,
            editNativeConfig(plan.location, snap.contents ?? null, plan.name, raw),
          );
      }
      if ((await this.snapshot(i.kind, plan)).hash !== hash)
        throw new Error('回读不匹配，请检查原生配置');
      await this.save(s);
      await rm(this.syncJournal);
      const location =
        plan.location.keys[0] === 'projects' ? plan.location.file + '#' + ws : plan.location.file;
      const affected =
        i.kind === 'mcp' && snap.hash !== hash
          ? [
              location,
              ...(plan.location.cli === 'codex'
                ? [path.join(this.options.home ?? homedir(), '.codex/config.toml')]
                : []),
            ]
          : [];
      return {
        id: i.id,
        changedNative: affected.map((file) => digest(file + '\0' + plan.name).slice(0, 20)),
      };
    });
  }
  delete(ws: string, id: unknown, revision: unknown) {
    return this.run(async () => {
      const s = await this.load(),
        i = this.item(s.data, ws, id);
      if (i.revision !== revision) throw new Error('条目已变化，请刷新后重试');
      s.data.items = s.data.items.filter((x) => x !== i);
      await this.save(s);
      if (i.kind === 'skill')
        await rm(path.join(this.options.directory, 'packages', i.id), {
          recursive: true,
          force: true,
        });
    });
  }
}
