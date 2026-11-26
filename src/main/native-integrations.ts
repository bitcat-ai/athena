import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import JSON5 from 'json5';
import { parse as parseToml } from 'smol-toml';
import type { AgentId } from '../shared/types';
import {
  integrationTargets,
  type IntegrationScope,
  type McpDefinition,
} from '../shared/integration-library';

export interface NativeLocation {
  workspace: string;
  cli: AgentId;
  scope: IntegrationScope;
  root: string;
  file: string;
  keys: string[];
  skills: string;
}
export function nativeLocations(
  workspace: string,
  home = homedir(),
  env: NodeJS.ProcessEnv = process.env,
): NativeLocation[] {
  const codex = env.CODEX_HOME || path.join(home, '.codex');
  const claude = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const pi = env.PI_CODING_AGENT_DIR || path.join(home, '.pi/agent');
  const kimi = env.KIMI_CODE_HOME || path.join(home, '.kimi-code');
  const opencode =
    env.OPENCODE_CONFIG_DIR ||
    path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
  const rows: NativeLocation[] = [];
  function add(
    cli: AgentId,
    scope: IntegrationScope,
    root: string,
    config: string,
    skills: string,
    keys = ['mcpServers'],
  ) {
    rows.push({
      workspace,
      cli,
      scope,
      root: path.resolve(root),
      file: path.resolve(root, config),
      skills: path.resolve(root, skills),
      keys,
    });
  }
  add('codex', 'project', workspace, '.codex/config.toml', '.agents/skills', ['mcp_servers']);
  add('codex', 'user', codex, 'config.toml', path.join(home, '.agents/skills'), ['mcp_servers']);
  add('claude', 'project', workspace, '.mcp.json', '.claude/skills');
  const claudeFile = env.CLAUDE_CONFIG_DIR
    ? path.join(claude, '.claude.json')
    : path.join(home, '.claude.json');
  add('claude', 'user', path.dirname(claudeFile), claudeFile, path.join(claude, 'skills'));
  // Claude's project-private registrations live alongside its user configuration.
  add(
    'claude',
    'project',
    path.dirname(claudeFile),
    claudeFile,
    path.join(workspace, '.claude/skills'),
    ['projects', workspace, 'mcpServers'],
  );
  add('pi', 'project', workspace, '.pi/mcp.json', '.pi/skills');
  add('pi', 'user', pi, 'mcp.json', 'skills');
  add('kimi', 'project', workspace, '.kimi-code/mcp.json', '.kimi-code/skills');
  add('kimi', 'user', kimi, 'mcp.json', 'skills');
  add('gemini', 'project', workspace, '.gemini/settings.json', '.gemini/skills');
  add('gemini', 'user', home, '.gemini/settings.json', '.gemini/skills');
  add('cursor', 'project', workspace, '.cursor/mcp.json', '.cursor/skills');
  add('cursor', 'user', home, '.cursor/mcp.json', '.cursor/skills');
  for (const [scope, base, skills] of [
    ['project', workspace, '.opencode/skills'],
    ['user', opencode, 'skills'],
  ] as const) {
    const names = ['opencode.json', 'opencode.jsonc'].filter((name) =>
      existsSync(path.join(base, name)),
    );
    for (const file of names.length ? names : ['opencode.json'])
      add('opencode', scope, base, file, skills, ['mcp']);
  }
  return rows;
}
export const isMap = (v: unknown): v is Record<string, unknown> =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v));
export function assertName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value) ||
    ['constructor', 'prototype', '__proto__'].includes(value)
  )
    throw new Error('名称仅可使用字母、数字、点、短横线与下划线');
  return value;
}
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
function ordered(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(ordered);
  if (isMap(value) && !(value instanceof Date))
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, ordered(value[k])]),
    );
  return value;
}
export const valueHash = (v: unknown) => digest(JSON.stringify(ordered(v)));
export function configEntries(location: NativeLocation, contents: string) {
  const parsed: unknown = contents.trim()
    ? location.cli === 'codex'
      ? parseToml(contents)
      : JSON5.parse(contents)
    : {};
  let current = parsed;
  for (const key of location.keys) {
    if (!isMap(current)) throw new Error('原生配置格式不正确');
    if (!Object.hasOwn(current, key)) return {};
    current = current[key];
  }
  if (!isMap(current)) throw new Error('MCP 服务列表格式不正确');
  return current;
}
const ref = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
function text(v: unknown, label: string, empty = false): string {
  if (typeof v !== 'string' || (!empty && !v.trim()) || v.includes('\0') || v.length > 32_768)
    throw new Error(label + '格式不正确');
  return v;
}
function pairs(v: unknown, label: string): Record<string, string> {
  if (v === undefined) return {};
  if (!isMap(v) || Object.keys(v).length > 128) throw new Error(label + '格式不正确');
  return Object.fromEntries(
    Object.entries(v).map(([key, val]) => {
      if (
        !key ||
        /[\x00-\x20=:]/.test(key) ||
        ['__proto__', 'constructor', 'prototype'].includes(key)
      )
        throw new Error(label + '名称不正确');
      return [key, text(val, label, true)];
    }),
  );
}
export function validateDefinition(value: unknown): McpDefinition {
  if (!isMap(value)) throw new Error('请填写连接定义');
  if (value.transport === 'stdio') {
    const args = value.args ?? [];
    if (!Array.isArray(args) || args.length > 256) throw new Error('命令参数格式不正确');
    return {
      transport: 'stdio',
      command: text(value.command, '命令'),
      args: args.map((a) => text(a, '命令参数', true)),
      env: pairs(value.env, '环境变量'),
      ...(value.cwd ? { cwd: text(value.cwd, '工作目录') } : {}),
    };
  }
  if (value.transport !== 'http') throw new Error('连接方式不受支持');
  const url = text(value.url, 'URL');
  let parsed: URL;
  try {
    parsed = new URL(url.replace(ref, 'value'));
  } catch {
    throw new Error('请填写有效的 HTTP 或 HTTPS 地址');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error('地址必须使用 HTTP 或 HTTPS，凭据请使用请求头');
  const headers = pairs(value.headers, '请求头');
  if (
    Object.entries(headers).some(
      ([k, v]) => !/^[!#$%&'*+.^_\x60|~0-9A-Za-z-]+$/.test(k) || /[\r\n]/.test(v),
    )
  )
    throw new Error('请求头格式不正确');
  return { transport: 'http', url, headers };
}
function convertStrings(def: McpDefinition, fn: (v: string) => string): McpDefinition {
  const convert = (v: Record<string, string>) =>
    Object.fromEntries(Object.entries(v).map(([k, s]) => [k, fn(s)]));
  return def.transport === 'http'
    ? { ...def, url: fn(def.url), headers: convert(def.headers) }
    : {
        ...def,
        command: fn(def.command),
        args: def.args.map(fn),
        env: convert(def.env),
        ...(def.cwd ? { cwd: fn(def.cwd) } : {}),
      };
}
export function resolveDefinition(def: McpDefinition, env = process.env): McpDefinition {
  return convertStrings(def, (v) =>
    v.replace(ref, (_, name: string) => {
      if (
        [
          'ATHENA_REPOSITORY_MCP_TOKEN',
          'ATHENA_REPOSITORY_MCP_URL',
          'WORKBENCH_CODER_TOKEN',
        ].includes(name)
      )
        throw new Error('此凭据属于宿主连接');
      if (env[name] === undefined) throw new Error('请设置环境变量 ' + name);
      return env[name]!;
    }),
  );
}
const commonKeys = [
  'type',
  'transport',
  'url',
  'httpUrl',
  'command',
  'args',
  'env',
  'environment',
  'cwd',
  'headers',
  'http_headers',
  'env_http_headers',
  'env_vars',
  'bearer_token_env_var',
  'bearerTokenEnvVar',
];
export function nativeExtras(value: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(isMap(value) ? value : {}).filter(
      ([key, val]) =>
        !commonKeys.includes(key) &&
        !['description', 'alwaysLoad'].includes(key) &&
        (key !== 'enabled' || val !== true) &&
        (key !== 'disabled' || val !== false),
    ),
  );
}
export function decodeNative(cli: AgentId, value: unknown, retainExtras = false): McpDefinition {
  if (!isMap(value)) throw new Error('原生配置格式不正确');
  if (
    [value.type, value.transport].some(
      (mode) =>
        mode &&
        !['stdio', 'http', 'streamable-http', 'streamable_http', 'local', 'remote'].includes(
          String(mode),
        ),
    )
  )
    throw new Error('此服务使用专属传输方式');
  if (cli === 'gemini' && value.url && !value.httpUrl) throw new Error('此配置使用旧版 SSE 传输');
  if (!retainExtras && (value.enabled === false || value.disabled === true))
    throw new Error('该服务已在来源 CLI 停用');
  const unknown = Object.keys(value).filter(
    (k) =>
      !commonKeys.includes(k) && !['description', 'enabled', 'disabled', 'alwaysLoad'].includes(k),
  );
  if (!retainExtras && unknown.length) throw new Error('含 CLI 专属配置：' + unknown.join('、'));
  const command = Array.isArray(value.command) ? value.command[0] : value.command;
  let def: McpDefinition;
  if (command) {
    const env = pairs(value.env ?? value.environment, '环境变量');
    if (value.env_vars !== undefined) {
      if (!Array.isArray(value.env_vars)) throw new Error('环境变量引用格式不正确');
      for (const k of value.env_vars) {
        const key = text(k, '环境变量');
        env[key] = '$' + '{' + key + '}';
      }
    }
    def = validateDefinition({
      transport: 'stdio',
      command,
      args: Array.isArray(value.command) ? value.command.slice(1) : value.args,
      env,
      cwd: value.cwd,
    });
  } else {
    const headers = pairs(value.headers ?? value.http_headers, '请求头');
    for (const [k, v] of Object.entries(pairs(value.env_http_headers, '请求头环境变量')))
      headers[k] = '$' + '{' + v + '}';
    const bearer = value.bearer_token_env_var ?? value.bearerTokenEnvVar;
    if (bearer) headers.Authorization = 'Bearer $' + '{' + text(bearer, '认证环境变量') + '}';
    def = validateDefinition({ transport: 'http', url: value.httpUrl ?? value.url, headers });
  }
  if (
    cli === 'pi' &&
    Object.values(def.transport === 'stdio' ? def.env : def.headers).some((v) => v.startsWith('!'))
  )
    throw new Error('Pi 命令型凭据需要在原生 CLI 中使用');
  return convertStrings(def, (v) => {
    if (cli === 'opencode') v = v.replace(/\{env:([A-Za-z_]\w*)\}/g, (_, n) => '$' + '{' + n + '}');
    if (cli === 'cursor') v = v.replace(/\$\{env:([A-Za-z_]\w*)\}/g, (_, n) => '$' + '{' + n + '}');
    if (cli === 'gemini') v = v.replace(/\$([A-Za-z_]\w*)/g, (_, n) => '$' + '{' + n + '}');
    if (/\$\{[^}]+[:/-][^}]*\}|\$\{workspaceFolder\}|\{file:[^}]+\}/.test(v))
      throw new Error('此配置引用了来源 CLI 专属变量');
    return v;
  });
}
export function encodeNative(cli: AgentId, source: McpDefinition): Record<string, unknown> {
  const d = convertStrings(source, (v) =>
    v.replace(ref, (whole, n: string) => {
      if (cli === 'opencode') return '{env:' + n + '}';
      if (cli === 'cursor') return '$' + '{env:' + n + '}';
      return whole;
    }),
  );
  if (
    cli === 'pi' &&
    Object.values(d.transport === 'stdio' ? d.env : d.headers).some((v) => v.startsWith('!'))
  )
    throw new Error('此固定值在 Pi 中会作为命令执行，无法等价同步');
  if (d.transport === 'stdio') {
    if (d.cwd && ['claude', 'cursor', 'opencode'].includes(cli))
      throw new Error(integrationTargets[cli] + ' 无法表达自定义工作目录，请使用绝对路径');
    if (cli === 'opencode') {
      if (d.cwd) throw new Error('OpenCode 的本地 MCP 配置无法表达工作目录');
      return {
        type: 'local',
        command: [d.command, ...d.args],
        ...(Object.keys(d.env).length ? { environment: d.env } : {}),
        enabled: true,
      };
    }
    const env = { ...d.env };
    const inherited: string[] = [];
    if (cli === 'codex') {
      if ([d.command, ...d.args, d.cwd ?? ''].some((v) => v.match(ref)))
        throw new Error('Codex 无法展开命令或参数里的环境变量引用');
      for (const [k, v] of Object.entries(env))
        if (v.match(ref)) {
          if (v !== '$' + '{' + k + '}') throw new Error('Codex 的 stdio 环境变量仅支持同名引用');
          inherited.push(k);
          delete env[k];
        }
    }
    return {
      command: d.command,
      args: d.args,
      ...(Object.keys(env).length ? { env } : {}),
      ...(inherited.length ? { env_vars: inherited } : {}),
      ...(d.cwd ? { cwd: d.cwd } : {}),
    };
  }
  if (cli === 'codex') {
    if (d.url.match(ref)) throw new Error('Codex 的 URL 无法展开环境变量引用');
    const fixed: Record<string, string> = {},
      vars: Record<string, string> = {};
    let bearer: string | undefined;
    for (const [k, v] of Object.entries(d.headers)) {
      const env = /^\$\{([A-Za-z_]\w*)\}$/.exec(v);
      const token = /^Bearer \$\{([A-Za-z_]\w*)\}$/.exec(v);
      if (env) vars[k] = env[1];
      else if (k.toLowerCase() === 'authorization' && token) bearer = token[1];
      else if (v.match(ref)) throw new Error('Codex 请求头仅支持完整环境变量或 Bearer 引用');
      else fixed[k] = v;
    }
    return {
      url: d.url,
      ...(Object.keys(fixed).length ? { http_headers: fixed } : {}),
      ...(Object.keys(vars).length ? { env_http_headers: vars } : {}),
      ...(bearer ? { bearer_token_env_var: bearer } : {}),
    };
  }
  if (cli === 'kimi') {
    const headers = { ...d.headers };
    let bearer: string | undefined;
    for (const [key, val] of Object.entries(headers)) {
      const match = /^Bearer \$\{([A-Za-z_]\w*)\}$/.exec(val);
      if (key.toLowerCase() === 'authorization' && match) {
        bearer = match[1];
        delete headers[key];
      } else if (val.match(ref)) throw new Error('Kimi HTTP 仅支持 Bearer 认证环境变量');
    }
    if (d.url.match(ref)) throw new Error('Kimi URL 不支持环境变量引用');
    return {
      url: d.url,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(bearer ? { bearerTokenEnvVar: bearer } : {}),
    };
  }
  return {
    ...(cli === 'opencode'
      ? { type: 'remote', enabled: true }
      : cli === 'claude'
        ? { type: 'http' }
        : {}),
    [cli === 'gemini' ? 'httpUrl' : 'url']: d.url,
    ...(Object.keys(d.headers).length ? { headers: d.headers } : {}),
  };
}
export function mergeDefinition(
  previous: unknown,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const extra = Object.fromEntries(
    Object.entries(isMap(previous) ? previous : {}).filter(([key]) => !commonKeys.includes(key)),
  );
  return {
    ...extra,
    ...next,
    ...(extra.enabled === false && next.enabled === true ? { enabled: false } : {}),
  };
}

export function convertNativeOptions(
  from: AgentId,
  to: AgentId,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (from === to) return options;
  const translated: Record<string, unknown> = {};
  const rules = [
    { codex: 'enabled_tools', kimi: 'enabledTools', gemini: 'includeTools' },
    { codex: 'disabled_tools', kimi: 'disabledTools', gemini: 'excludeTools' },
    { codex: 'startup_timeout_sec', kimi: 'startupTimeoutMs' },
    { codex: 'tool_timeout_sec', kimi: 'toolTimeoutMs', gemini: 'timeout' },
  ] as Partial<Record<AgentId, string>>[];
  for (const [key, value] of Object.entries(options)) {
    if (
      (key === 'enabled' || key === 'disabled') &&
      ['codex', 'opencode', 'pi', 'kimi'].includes(to)
    ) {
      translated.enabled = key === 'disabled' ? !value : value;
      continue;
    }
    const target = rules.find((rule) => rule[from] === key)?.[to];
    if (!target)
      throw new Error(
        integrationTargets[from] + ' 的 ' + key + ' 无法等价转换到 ' + integrationTargets[to],
      );
    if (typeof value === 'number' && from === 'codex') translated[target] = value * 1000;
    else if (typeof value === 'number' && to === 'codex') translated[target] = value / 1000;
    else translated[target] = value;
  }
  return translated;
}
