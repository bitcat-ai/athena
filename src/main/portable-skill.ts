import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { missing, within } from './integration-files';
import { skillMetadata } from './skill-registry';
import { valueHash } from './native-integrations';

export interface SkillPackage {
  userInvocableOnly?: boolean;
  directory: string;
  name: string;
  description: string;
  revision: string;
  files: Record<string, string>;
  hasGitMetadata: boolean;
}
export async function inspectPackage(
  directory: string,
  signal?: AbortSignal,
): Promise<SkillPackage> {
  const root = await realpath(directory);
  const files: Record<string, string> = Object.create(null);
  let hasGitMetadata = false;
  let count = 0,
    bytes = 0;
  async function visit(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted();
      if (entry.name === '.git') {
        hasGitMetadata = true;
        continue;
      }
      const full = path.join(dir, entry.name),
        key = path.relative(root, full);
      if (++count > 8192) throw new Error('Skill 包含过多文件');
      if (entry.isDirectory()) {
        files[key] = 'dir';
        await visit(full);
      } else if (entry.isSymbolicLink()) {
        const link = await readlink(full);
        if (
          path.isAbsolute(link) ||
          !within(root, path.resolve(dir, link)) ||
          !within(root, await realpath(full))
        )
          throw new Error('Skill 包内链接指向外部文件');
        files[key] = 'link:' + link;
      } else if (entry.isFile()) {
        const info = await lstat(full);
        bytes += info.size;
        if (bytes > 128 * 1024 * 1024) throw new Error('Skill 包超过 128 MB');
        files[key] =
          (info.mode & 0o111) +
          ':' +
          createHash('sha256')
            .update(await readFile(full, { signal }))
            .digest('hex');
      } else throw new Error('Skill 包含无法同步的特殊文件');
    }
  }
  await visit(root);
  if (!Object.hasOwn(files, 'SKILL.md')) throw new Error('所选目录缺少 SKILL.md');
  const entry = path.join(root, 'SKILL.md');
  if ((await lstat(await realpath(entry))).size > 1024 * 1024) throw new Error('Skill 入口过大');
  const metadata = skillMetadata(await readFile(entry, 'utf8'));
  if (!metadata) throw new Error('SKILL.md 需要有效的 name 和 description');
  return { directory: root, ...metadata, revision: valueHash(files), hasGitMetadata, files };
}
export async function skillResourcePage(
  directory: string,
  offset: unknown = 0,
  signal?: AbortSignal,
) {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error('资源位置无效');
  const pkg = await inspectPackage(directory, signal);
  const paths = Object.keys(pkg.files)
    .filter((p) => pkg.files[p] !== 'dir')
    .sort();
  return {
    entry: 'SKILL.md',
    revision: pkg.revision,
    files: paths.slice(offset, offset + 100),
    total: paths.length,
    ...(offset + 100 < paths.length ? { nextOffset: offset + 100 } : {}),
  };
}
export async function existingPackage(dir: string): Promise<SkillPackage | undefined> {
  try {
    await lstat(dir);
  } catch (e) {
    if (missing(e)) return;
    throw e;
  }
  return inspectPackage(dir);
}
export async function stagePackage(source: SkillPackage, parent: string): Promise<string> {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const stage = path.join(parent, '.athena-skill-' + randomUUID());
  await mkdir(stage, { mode: 0o700 });
  try {
    for (const [key, stamp] of Object.entries(source.files)) {
      const from = path.join(source.directory, key),
        to = path.join(stage, key);
      if (stamp === 'dir') await mkdir(to, { recursive: true });
      else if (stamp.startsWith('link:')) await symlink(stamp.slice(5), to);
      else {
        await copyFile(from, to);
        await chmod(to, 0o600 | (Number(stamp.split(':', 1)[0]) & 0o111));
      }
    }
    if ((await inspectPackage(stage)).revision !== source.revision)
      throw new Error('Skill 文件已变化，请刷新后重新确认');
    return stage;
  } catch (e) {
    await rm(stage, { recursive: true, force: true });
    throw e;
  }
}
interface SwapJournal {
  target: string;
  stage?: string;
  backup: string;
  before: string | null;
  after: string | null;
}
export async function recoverPackageSwap(journal: string) {
  let swap: SwapJournal;
  try {
    swap = JSON.parse(await readFile(journal, 'utf8'));
  } catch (e) {
    if (missing(e)) return;
    throw e;
  }
  const parent = path.dirname(swap.target);
  const owned = (p: string, tag: string) =>
    path.dirname(p) === parent &&
    new RegExp('^\\.athena-' + tag + '-[a-f0-9-]{36}$').test(path.basename(p));
  if (
    !path.isAbsolute(swap.target) ||
    !owned(swap.backup, 'rollback') ||
    (swap.stage && !owned(swap.stage, 'skill'))
  )
    throw new Error('Skill 恢复记录无效');
  const saved = await existingPackage(swap.backup),
    current = await existingPackage(swap.target);
  if (saved?.hasGitMetadata && current)
    throw new Error('恢复副本包含 Git 元数据，原包保存在 ' + swap.backup);
  if (saved && saved.revision !== swap.before)
    throw new Error('原生备份已变化，请检查 ' + swap.backup);
  if (saved && !current && swap.after !== null) await rename(swap.backup, swap.target);
  else if (saved && (current?.revision ?? null) === swap.after)
    await rm(swap.backup, { recursive: true });
  else if (saved) throw new Error('原生 Skill 在恢复期间发生变化，原包保存在 ' + swap.backup);
  if (swap.stage) await rm(swap.stage, { recursive: true, force: true });
  await rm(journal);
}
export async function replacePackage(
  target: string,
  before: string | null,
  journal: string,
  source?: SkillPackage,
) {
  const parent = path.dirname(target);
  const stage = source ? await stagePackage(source, parent) : undefined;
  const backup = path.join(parent, '.athena-rollback-' + randomUUID());
  try {
    const current = await existingPackage(target);
    if (current?.hasGitMetadata)
      throw new Error('此包包含 Git 元数据。请从原包回读，或同步到独立的 CLI 安装目录');
    if ((current?.revision ?? null) !== before)
      throw new Error('目标 Skill 已变化，请刷新后重新确认');
    await writeFile(
      journal,
      JSON.stringify({ target, before, stage, backup, after: source?.revision ?? null }),
      { flag: 'wx', mode: 0o600 },
    );
    if (current) await rename(target, backup);
    try {
      if (stage) await rename(stage, target);
    } catch (e) {
      if (current) await rename(backup, target);
      throw e;
    }
    if (current) await rm(backup, { recursive: true });
    await rm(journal);
  } finally {
    if (stage) await rm(stage, { recursive: true, force: true });
  }
}
