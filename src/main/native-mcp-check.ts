import { stripVTControlCharacters } from 'node:util';
import type { AgentId } from '../shared/types';
import { CodexSession } from './agents';
import { readCliOutput } from './agent-process';
import { DirectMcp } from './direct-mcp';
import { decodeNative, isMap } from './native-integrations';

export async function checkNativeMcp(
  cli: AgentId,
  executable: string | undefined,
  workspace: string,
  name: string,
  raw: unknown,
  scope: 'project' | 'user',
  privateProject: boolean,
): Promise<string> {
  if (!executable) return '配置已写入，未检测到目标 CLI';
  if (!isMap(raw)) return '原生条目已移除';
  if (raw.enabled === false || raw.disabled === true) return '原生 CLI 已停用此服务';
  const signal = AbortSignal.timeout(25_000);
  if (cli === 'claude') {
    const result = stripVTControlCharacters(
      await readCliOutput(executable, workspace, ['mcp', 'get', name], '', signal),
    );
    const location = result.match(/^Scope:\s*(.+)$/im)?.[1] ?? '';
    if (
      (scope === 'user' && !/user/i.test(location)) ||
      (scope === 'project' && !(privateProject ? /local/i : /project config/i).test(location))
    )
      return '此项目优先使用另一条同名配置';
    const status = result.match(/^Status:\s*(.+)$/im)?.[1] ?? '';
    if (/pending|approv|trust/i.test(status)) return '待批准 · 在 Claude Code 中确认项目服务';
    if (/auth|log.?in/i.test(status)) return '待登录 · 在 Claude Code 中完成认证';
    if (/\bconnected\b/i.test(status)) return 'Claude Code 已连接';
    return 'Claude Code 未确认连接';
  }
  if (cli === 'cursor') {
    const output = await readCliOutput(
      executable,
      workspace,
      ['mcp', 'list-tools', name],
      '',
      signal,
    );
    if (/not approved|pending approval|not enabled/i.test(output))
      return '待批准 · 在 Cursor 中启用此服务';
    if (/unauthenticated|not logged in|authentication required/i.test(output))
      return '待登录 · 在 Cursor 中完成认证';
    if (!output.trim() || /failed|error connecting|not found/i.test(output))
      return 'Cursor 未确认工具目录';
    return 'Cursor 已读取工具目录';
  }
  if (cli === 'codex') {
    const session = new CodexSession({
      workspace,
      executablePath: executable,
      tools: [],
      callTool: async () => ({ text: '不可用', isError: true }),
      onEvent() {},
    });
    try {
      const thread = await session.requestMcp('thread/start', {
        cwd: workspace,
        ephemeral: true,
        sandbox: 'read-only',
        approvalPolicy: 'never',
        config: { mcp_servers: { [name]: raw } },
        developerInstructions: 'Read the selected MCP status only.',
      });
      const status = await session.requestMcp('mcpServerStatus/list', {
        threadId: thread.thread.id,
        serverName: name,
        detail: 'toolsAndAuthOnly',
      });
      const server = status.data?.find((v: { name: string }) => v.name === name);
      if (
        server?.authStatus === 'notLoggedIn' ||
        server?.runtimeStatus === 'authenticationRequired'
      )
        return '待登录 · 在 Codex 中完成认证';
      if (server?.runtimeStatus === 'connected' && isMap(server.tools) && !server.toolsError)
        return 'Codex 已连接 · ' + Object.keys(server.tools).length + ' 个工具';
      return 'Codex 未确认连接';
    } finally {
      session.close();
    }
  }
  // These CLIs check all registered servers at once. Probe only the selected definition.
  const direct = new DirectMcp();
  try {
    const tools = await direct.connect(decodeNative(cli, raw), workspace);
    return '服务可达 · ' + Object.keys(tools).length + ' 个工具，原生 CLI 授权待核对';
  } finally {
    direct.close();
  }
}
