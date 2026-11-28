import type { AgentId } from '../shared/types';
import type { ProviderSkill, WorkspaceSkill } from '../shared/skills';
import {
  integrationTargets,
  type ManagedIntegration,
  type NativeIntegration,
  type NativeBinding,
} from '../shared/integration-library';
import type { LocalMcpServer } from '../shared/local-mcp';

export interface IntegrationRow {
  id: string;
  name: string;
  source: string;
  detail: string;
  item?: ManagedIntegration;
  server?: LocalMcpServer;
  native?: NativeIntegration;
  bound?: { item: ManagedIntegration; binding: NativeBinding };
  task?: { name: string; source: 'local' | 'provider'; available: boolean };
  issue?: string;
  location?: string;
}

export function skillSources(
  scanned: NativeIntegration[],
  provider: ProviderSkill[],
): NativeIntegration[] {
  const sources = new Map(scanned.map((s) => [s.cli + '\0' + s.location + '/SKILL.md', s]));
  for (const skill of provider) {
    const key = skill.provider.id + '\0' + (skill.providerPath ?? skill.name);
    const prior = sources.get(key);
    sources.set(key, {
      id: 'provider:' + skill.provider.id + ':' + skill.name,
      cli: skill.provider.id as AgentId,
      scope: prior?.scope ?? 'project',
      kind: 'skill',
      name: skill.name,
      location: skill.providerPath ?? '由 CLI 管理',
      providerReported: true,
      hash: skill.contentHash,
      problem: skill.providerPath?.endsWith('/SKILL.md')
        ? undefined
        : '此原生命令没有可导入的 Skill 包',
    });
  }
  return [...sources.values()];
}

// Preserve the distinction between a provider command and using the same package as local guidance.
export function skillServiceRows(
  items: ManagedIntegration[],
  sources: NativeIntegration[],
  local: WorkspaceSkill[],
  provider: ProviderSkill[],
): IntegrationRow[] {
  const rows: IntegrationRow[] = [];
  const byPath = new Map(
    sources.map((s) => [s.providerReported ? s.location : s.location + '/SKILL.md', s]),
  );
  const byProviderPath = new Map(
    sources.map((s) => [
      s.cli + '\0' + (s.providerReported ? s.location : s.location + '/SKILL.md'),
      s,
    ]),
  );
  const byProviderName = new Map(
    sources.filter((s) => s.providerReported).map((s) => [s.cli + '\0' + s.name, s]),
  );
  const byId = new Map(local.map((s) => [s.libraryId, s]));
  const localNames = new Set(local.map((s) => s.name));
  const bindings = new Map(
    items.flatMap((item) =>
      item.bindings.map(
        (binding) => [binding.cli + '\0' + binding.location, { item, binding }] as const,
      ),
    ),
  );
  const represented = new Set<string>();
  function add(row: IntegrationRow) {
    if (row.native) {
      represented.add(row.native.id);
      const directory = row.native.providerReported
        ? row.native.location.replace(/\/SKILL\.md$/, '')
        : row.native.location;
      row.bound = bindings.get(row.native.cli + '\0' + directory);
    }
    rows.push(row);
  }
  for (const item of items) {
    const effective = byId.get(item.id);
    add({
      id: item.id,
      item,
      name: item.name,
      source: 'Athena',
      detail: item.description,
      issue:
        !effective && localNames.has(item.name) ? '当前项目优先使用另一份同名 Skill。' : undefined,
      task: effective
        ? { name: item.name, source: 'local', available: effective.availability === 'usable' }
        : undefined,
    });
  }
  for (const skill of local.filter((s) => s.source !== 'athena')) {
    add({
      id: 'local:' + skill.entryPath,
      name: skill.name,
      source: skill.source === 'workspace' ? '当前项目' : '本机共享',
      detail: skill.description ?? '',
      native: byPath.get(skill.entryPath),
      location: skill.entryPath,
      issue: skill.diagnostics.map((d) => d.message).join('。'),
      task: { name: skill.name, source: 'local', available: skill.availability === 'usable' },
    });
  }
  for (const skill of provider) {
    const source = skill.providerPath
      ? (byProviderPath.get(skill.provider.id + '\0' + skill.providerPath) ??
        byPath.get(skill.providerPath))
      : byProviderName.get(skill.provider.id + '\0' + skill.name);
    add({
      id: 'provider:' + skill.provider.id + ':' + skill.name,
      name: skill.name,
      source: skill.provider.name,
      detail: skill.description,
      location: skill.providerPath,
      native: source,
      issue: source?.problem,
      task: { name: skill.name, source: 'provider', available: skill.userInvocable },
    });
  }
  for (const source of sources) {
    if (represented.has(source.id)) continue;
    add({
      id: source.id,
      name: source.name,
      source: integrationTargets[source.cli],
      detail: source.scope === 'project' ? '当前项目' : '本机用户',
      location: source.location,
      native: source,
      issue: source.problem,
    });
  }
  return rows;
}
