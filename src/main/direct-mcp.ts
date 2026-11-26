import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { resolveDefinition } from './native-integrations';
import { executableDirectories } from './agent-discovery';
import type { McpDefinition } from '../shared/integration-library';

export class DirectMcp {
  constructor(private readonly httpFetch?: typeof fetch) {}
  private client = new Client({ name: 'Athena', version: '1' });
  private abort = new AbortController();
  async connect(definition: McpDefinition, workspace: string) {
    const d = resolveDefinition(definition);
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(25000)]);
    const transport =
      d.transport === 'http'
        ? new StreamableHTTPClientTransport(new URL(d.url), {
            fetch: this.httpFetch,
            requestInit: { headers: d.headers, credentials: 'omit' },
          })
        : new StdioClientTransport({
            command: d.command,
            args: d.args,
            cwd: d.cwd ? path.resolve(workspace, d.cwd) : workspace,
            stderr: 'ignore',
            env: { PATH: (await executableDirectories()).join(path.delimiter), ...d.env },
          });
    try {
      this.abort.signal.throwIfAborted();
      await this.client.connect(transport, { signal, timeout: 20_000 });
      const tools: Record<string, Record<string, unknown>> = Object.create(null);
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await this.client.listTools(cursor ? { cursor } : {}, {
          signal,
          timeout: 20_000,
        });
        for (const tool of page.tools) tools[tool.name] = tool;
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error('工具分页循环');
        if (cursor) seen.add(cursor);
      } while (cursor);
      return tools;
    } catch (e) {
      if (e instanceof UnauthorizedError || (e as { code?: number }).code === 401)
        throw new Error('此 MCP 需要登录，请使用已登录的原生 CLI 来源或填写认证环境变量');
      if ((e as { code?: number }).code === 403)
        throw new Error('服务拒绝访问（HTTP 403），请核对服务地址和授权');
      throw e;
    }
  }
  call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    return this.client.callTool({ name, arguments: args }, undefined, { signal, timeout: 60_000 });
  }
  close() {
    this.abort.abort();
    void this.client.close().catch(() => {});
  }
}
