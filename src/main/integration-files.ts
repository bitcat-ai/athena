import { lstat, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from 'jsonc-parser/lib/esm/main.js';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { isMap, valueHash, type NativeLocation } from './native-integrations';

export const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';
export async function readText(file: string): Promise<string | null> {
  try {
    if ((await stat(file)).size > 8 * 1024 * 1024) throw new Error('配置文件过大，无法安全编辑');
    return await readFile(file, 'utf8');
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}
export const within = (parent: string, child: string) =>
  child === parent || child.startsWith(parent + path.sep);
export async function ensureReadablePath(root: string, file: string): Promise<void> {
  try {
    const actual = await realpath(file);
    if (!within(await realpath(root), actual)) throw new Error('来源符号链接位于所选范围之外');
  } catch (e) {
    if (!missing(e)) throw e;
  }
}
export async function checkedPath(root: string, file: string): Promise<void> {
  if (!within(path.resolve(root), path.resolve(file))) throw new Error('目标位于所选范围之外');
  // Refuse a redirected component at write time, including a dangling link.
  let cursor = path.resolve(root);
  const roots = [
    cursor,
    ...path
      .relative(cursor, file)
      .split(path.sep)
      .filter(Boolean)
      .map((s) => (cursor = path.join(cursor, s))),
  ];
  for (const p of roots) {
    try {
      if ((await lstat(p)).isSymbolicLink())
        throw new Error('目标路径包含符号链接，请在原位置管理');
    } catch (e) {
      if (missing(e)) break;
      throw e;
    }
  }
}
export async function replaceText(file: string, before: string | null, after: string) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), '.athena-' + randomUUID() + '.tmp');
  try {
    const mode = before === null ? 0o600 : (await stat(file)).mode & 0o777;
    await writeFile(tmp, after, { flag: 'wx', mode });
    if ((await readText(file)) !== before) throw new Error('文件已变化，请刷新后重新确认');
    await rename(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}

function inline(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(inline).join(', ') + ']';
  if (isMap(v) && !(v instanceof Date))
    return (
      '{ ' +
      Object.entries(v)
        .map(([k, val]) => JSON.stringify(k) + ' = ' + inline(val))
        .join(', ') +
      ' }'
    );
  return stringifyToml({ value: v } as Parameters<typeof stringifyToml>[0])
    .trim()
    .replace(/^value\s*=\s*/, '');
}
function parsedPath(x: unknown): string[] {
  const keys: string[] = [];
  while (isMap(x) || Array.isArray(x)) {
    if (Array.isArray(x)) {
      x = x[0];
      continue;
    }
    const k = Object.keys(x)[0];
    if (k === undefined) break;
    keys.push(k);
    x = x[k];
  }
  return keys;
}
function starts(keys: string[], prefix: string[]) {
  return prefix.every((s, i) => keys[i] === s);
}
function changeAt(obj: Record<string, unknown>, keys: string[], value: unknown) {
  let part = obj;
  for (const key of keys.slice(0, -1)) {
    if (!Object.hasOwn(part, key))
      Object.defineProperty(part, key, {
        value: {},
        enumerable: true,
        writable: true,
        configurable: true,
      });
    const v = part[key];
    if (!isMap(v)) throw new Error('配置键已有其他用途');
    part = v;
  }
  const last = keys[keys.length - 1];
  if (value === undefined) delete part[last];
  else
    Object.defineProperty(part, last, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
}
function tomlEdit(
  source: string,
  name: string,
  value: Record<string, unknown> | undefined,
): string {
  const expected = parseToml(source) as Record<string, unknown>;
  const target = ['mcp_servers', name];
  changeAt(expected, target, value);
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  let section: string[] = [];
  let output = '';
  let placed = false;
  for (let i = 0; i < lines.length; i++) {
    let statement = lines[i];
    const trimmed = statement.trimStart();
    if (!trimmed.trim() || trimmed.startsWith('#')) {
      output += statement;
      continue;
    }
    if (trimmed.startsWith('[')) {
      section = parsedPath(parseToml(statement.trim() + '\n__athena_field = 0')).slice(0, -1);
      if (!starts(section, target)) output += statement;
      continue;
    }
    let parsed: Record<string, unknown>;
    for (;;) {
      try {
        parsed = parseToml(statement);
        break;
      } catch (e) {
        if (++i >= lines.length) throw e;
        statement += lines[i];
      }
    }
    // Find the assignment separator outside quoted dotted keys.
    const match = /^(\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[^="'\n])+?)\s*=/.exec(statement);
    if (!match) throw new Error('无法定位 TOML 配置项');
    const relative = parsedPath(parseToml(match[1] + '=0'));
    const keys = section.concat(relative);
    if (starts(keys, target)) continue;
    if (starts(target, keys)) {
      let node: unknown = parsed;
      for (const key of relative) node = (node as Record<string, unknown>)[key];
      if (!isMap(node)) throw new Error('配置键已有其他用途');
      changeAt(node, target.slice(keys.length), value);
      output += match[1] + ' = ' + inline(node) + eol;
      placed = true;
    } else output += statement;
  }
  if (!placed && value !== undefined) {
    output +=
      (output && !output.endsWith('\n') ? eol : '') +
      eol +
      '[mcp_servers.' +
      JSON.stringify(name) +
      ']' +
      eol;
    for (const [key, v] of Object.entries(value))
      output += JSON.stringify(key) + ' = ' + inline(v) + eol;
  }
  const actual = parseToml(output);
  if (
    value === undefined &&
    !Object.hasOwn(actual, 'mcp_servers') &&
    isMap(expected.mcp_servers) &&
    !Object.keys(expected.mcp_servers).length
  )
    delete expected.mcp_servers;
  if (valueHash(actual) !== valueHash(expected))
    throw new Error('无法保留原 TOML 配置，请检查配置结构');
  return output;
}
export function editNativeConfig(
  location: NativeLocation,
  before: string | null,
  name: string,
  value: Record<string, unknown> | undefined,
): string {
  if (location.cli === 'codex') return tomlEdit(before ?? '', name, value);
  const input = before?.trim() ? before : '{}\n';
  const errors: ParseError[] = [];
  const data: unknown = parseJsonc(input, errors, { allowTrailingComma: true });
  if (errors.length || !isMap(data))
    throw new Error('无法安全编辑原配置，请检查 JSON 或 JSONC 格式');
  const keys = location.keys.concat(name);
  changeAt(data, keys, value);
  const indent = input.match(/^[ \t]+(?=")/m)?.[0] ?? '  ';
  const output = applyEdits(
    input,
    modify(input, keys, value, {
      formattingOptions: {
        insertSpaces: !indent.includes('\t'),
        tabSize: indent.includes('\t') ? 2 : indent.length,
        eol: input.includes('\r\n') ? '\r\n' : '\n',
      },
    }),
  );
  if (valueHash(parseJsonc(output)) !== valueHash(data))
    throw new Error('无法保留原配置中的其他条目');
  return output.endsWith('\n') ? output : output + '\n';
}
