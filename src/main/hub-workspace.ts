import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { BrowserTool, ToolResult } from '../shared/types';
import type { HubComponent, HubPack, HubRole } from './knowledge-hub';
import type { SandboxActivity } from './sandbox-pool';
import type { SandboxProcess } from './sandbox-runtime';

/**
 * Work on the code a knowledge pack points at. The code is already checked out in a Coder
 * workspace the business keeps running, so nothing is cloned or copied: commands run in that
 * checkout, a change shows in the service that is already up, and a finished change is pushed
 * to an `athena/` branch from there. Which workspace and directory is the manifest's to say,
 * not the model's.
 */
export type HubShell = (workspace: string, script: string) => Promise<SandboxProcess>;
export interface HubRun {
  code: number | null;
  output: string;
  timedOut: boolean;
}
export type HubRunner = (
  program: SandboxProcess,
  input: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal,
  /** Output as it arrives, already without credentials, for whoever shows the work live. */
  onOutput?: (text: string) => void,
) => Promise<HubRun>;

const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
/** The account's login shell may be any; what runs in a workspace is written for sh. */
const remote = (script: string, ...args: string[]) =>
  `exec sh -c ${quote(script)} sh ${args.map(quote).join(' ')}`;
/** Credentials that a command may print: a token in an address, or a GitLab token by itself. */
const masked = (value: string) =>
  value.replace(/(\/\/[^/\s:@]+:)[^@\s]+@/g, '$1***@').replace(/\bglpat-[\w-]{8,}/g, '***');
const clip = (value: string, head: number, tail: number) =>
  value.length <= head + tail
    ? value
    : `${value.slice(0, head)}\n[… 省略 ${value.length - head - tail} 个字符 …]\n${value.slice(-tail)}`;

export const runProcess: HubRunner = (program, input, timeoutMs, signal, onOutput) =>
  new Promise((resolve, reject) => {
    const child = spawn(program.command, program.args, {
      env: program.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '';
    let timedOut = false;
    const take = (chunk: Buffer) => {
      output += chunk.toString('utf8');
      if (onOutput) {
        let text = chunk.toString('utf8');
        for (const secret of program.secrets ?? []) if (secret) text = text.split(secret).join('***');
        onOutput(masked(text));
      }
      // Keeps the start and the recent end of a long run, where the cause and the result are.
      if (output.length > 1_000_000) output = clip(output, 8000, 400_000);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      let text = output;
      for (const secret of program.secrets ?? []) if (secret) text = text.split(secret).join('***');
      resolve({ code, output: masked(text), timedOut });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });

const role = { type: 'string', enum: ['frontend', 'backend'] };
const schema = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object',
  properties: { component: role, ...properties },
  required: ['component', ...required],
  additionalProperties: false,
});
export const hubCodeTools: BrowserTool[] = [
  {
    name: 'workbench_code_exec',
    description:
      '在业务代码所在的工作区里运行一条 shell 命令，工作目录是该组件的仓库。用于读文件、搜索、查看 git 状态和运行构建检查。component 取 frontend 或 backend；返回退出码和输出。工作区是精简的 Linux：没有 rg，搜索用 grep -rn 和 find，读文件用 cat、sed -n。',
    inputSchema: schema(
      { command: { type: 'string' }, timeout_seconds: { type: 'integer', minimum: 1, maximum: 900 } },
      ['command'],
    ),
  },
  {
    name: 'workbench_code_write',
    description:
      '把完整内容写入业务仓库里的一个文件（相对仓库根目录的路径）。先用 workbench_code_exec 读到文件的当前内容，再写回改好的全文。',
    inputSchema: schema({ path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  },
  {
    name: 'workbench_code_apply',
    description:
      '让刚才的代码改动生效并返回结果：前端等待开发服务重新编译，后端编译并重启服务。失败时返回编译或启动输出，据此修正后再调用。',
    inputSchema: schema({}, []),
  },
  {
    name: 'workbench_code_publish',
    description:
      '把这个组件里本次的改动提交并推送到一条 athena/ 分支，返回分支名和提交号。只在改动已经生效并在页面上核实之后调用；工作区自身的适配文件不会被提交，主分支不会被改动。',
    inputSchema: schema({ message: { type: 'string' }, topic: { type: 'string' } }, ['message']),
  },
];
export const isHubCodeTool = (name: string) => hubCodeTools.some((tool) => tool.name === name);

const PUBLISH = `set -eu
cd "$1"; message="$2"; fresh="$3"; shift 3
export GIT_TERMINAL_PROMPT=0
# Push options may hold spaces (a merge request's title): kept one per line until the push.
options=$(mktemp); trap 'rm -f "$options"' EXIT
while [ "$1" != "--" ]; do printf '%s\n' "$1" >> "$options"; shift; done
shift
if [ -z "$(git status --porcelain -- . "$@")" ]; then echo "ATHENA nothing"; exit 0; fi
current=$(git rev-parse --abbrev-ref HEAD)
case "$current" in
  athena/*) branch="$current" ;;
  *) branch="$fresh"; git switch -q -c "$branch" ;;
esac
git add -A -- . "$@"
if git diff --cached --quiet; then echo "ATHENA nothing"; exit 0; fi
git commit -q -m "$message"
set --
while IFS= read -r option; do set -- "$@" -o "$option"; done < "$options"
git push -q "$@" -u origin "HEAD:refs/heads/$branch"
echo "ATHENA published"
echo "branch $branch"
echo "commit $(git rev-parse HEAD)"
git show --name-status --format= HEAD | head -50`;

/**
 * A command that is only to look: the state of the checkout is taken before and after, and a
 * difference is reported after the command's own output. Nothing is put back by itself.
 */
const CHANGED = 'ATHENA-CHANGED';
const LOOK = `cd "$1" || exit 1
state() { { git status --porcelain; git diff; } 2>/dev/null | cksum; }
before=$(state)
sh -c "$2"; code=$?
if [ "$before" != "$(state)" ]; then echo; echo ${CHANGED}; git status --porcelain 2>/dev/null | head -20; fi
exit $code`;

/**
 * Said with the result of applying, at the moment the agent decides what to do next: a list of
 * steps read at the start of a long task is forgotten by its end, and an agent left to itself
 * stops at "it works" without publishing.
 */
const AFTER_APPLY =
  '在右侧浏览器重新打开预览地址，核实功能真的可用（核实一两种情形即可）。核实通过后必须调用 workbench_code_publish 提交并推送到 athena/ 分支，用户已预先授权，不要询问也不要省略；然后调用 workbench_browser_guide 带用户走一遍新功能。';

export interface HubWorkspacesOptions {
  shell: HubShell;
  run?: HubRunner;
  now?: () => Date;
  /**
   * The sandbox manager's view of a workspace for one conversation: what is run there is
   * reported to it, so the work shows in the sandbox window like any sandbox's.
   */
  observe?: (workspace: string, conversationId: string) => SandboxActivity | undefined;
  /** Makes sure the workspace is running before it is used; starts it when it is not. */
  ensure?: (workspace: string, signal?: AbortSignal) => Promise<void>;
}

export class HubWorkspaces {
  private run: HubRunner;
  /** Workspaces reached in this run of the app; the first use of one shows as connecting. */
  private reached = new Set<string>();
  constructor(private options: HubWorkspacesOptions) {
    this.run = options.run ?? runProcess;
  }

  /** Runs `script` in the component's directory; with a `label` the run shows as a command. */
  private async remote(
    part: HubComponent,
    script: string,
    args: string[],
    timeoutSeconds: number,
    signal?: AbortSignal,
    input?: string,
    watch?: SandboxActivity,
    label?: string,
  ): Promise<HubRun> {
    if (!this.reached.has(part.workspace)) watch?.connection('connecting');
    try {
      await this.options.ensure?.(part.workspace, signal);
    } catch (error) {
      watch?.connection('failed');
      throw error;
    }
    const program = await this.options.shell(part.workspace, remote(script, part.directory, ...args));
    if (!this.reached.has(part.workspace)) watch?.connection('ready');
    this.reached.add(part.workspace);
    const id = randomBytes(4).toString('hex');
    if (label) watch?.started(id, label);
    // Enough of the output to follow along; the whole of it goes back to the agent.
    let shown = 0;
    const result = await this.run(
      program,
      input,
      timeoutSeconds * 1000,
      signal,
      label && watch
        ? (text) => {
            if (shown < 6000) watch.output('stdout', text.slice(0, 6000 - shown));
            shown += text.length;
          }
        : undefined,
    );
    if (label) watch?.finished(id, label, result.code);
    // 255 is ssh's own failure: the workspace was not reached, so the next use connects anew.
    if (result.code === 255) {
      this.reached.delete(part.workspace);
      watch?.connection('failed');
    }
    return result;
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    pack: HubPack | undefined,
    signal?: AbortSignal,
    conversationId?: string,
    /** The code may be read but not changed: a command that changes the checkout is reported. */
    readOnly = false,
  ): Promise<ToolResult> {
    const part = pack?.manifest.components[args.component as HubRole];
    if (!pack) return { text: '当前页面不属于任何已导入的业务知识包，没有可操作的代码仓库', isError: true };
    if (!part) return { text: `业务「${pack.manifest.name}」没有登记 ${String(args.component)} 组件`, isError: true };
    const watch = conversationId ? this.options.observe?.(part.workspace, conversationId) : undefined;
    try {
      if (name === 'workbench_code_exec') return await this.exec(part, args, signal, watch, readOnly);
      if (name === 'workbench_code_write') return await this.write(part, args, signal, watch);
      if (name === 'workbench_code_apply') return await this.apply(part, signal, watch);
      return await this.publish(part, args, signal, watch);
    } catch (error) {
      return { text: masked(error instanceof Error ? error.message : String(error)), isError: true };
    }
  }

  private async exec(
    part: HubComponent,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    watch?: SandboxActivity,
    readOnly = false,
  ) {
    const command = typeof args.command === 'string' ? args.command : '';
    if (!command.trim() || command.length > 20_000) return { text: '请给出要运行的命令', isError: true };
    const seconds =
      typeof args.timeout_seconds === 'number' && args.timeout_seconds >= 1 && args.timeout_seconds <= 900
        ? Math.floor(args.timeout_seconds)
        : 120;
    const first = command.trim().split('\n')[0];
    const result = await this.remote(
      part,
      readOnly ? LOOK : 'cd "$1" && exec sh -c "$2"',
      [command],
      seconds,
      signal,
      undefined,
      watch,
      first.slice(0, 200) + (first.length > 200 || command.trim().includes('\n') ? ' …' : ''),
    );
    // Read-only: the checkout was compared before and after, and a difference is said plainly.
    const at = readOnly ? result.output.lastIndexOf(CHANGED) : -1;
    const output = at < 0 ? result.output : result.output.slice(0, at);
    return {
      text: JSON.stringify({
        exit_code: result.code,
        ...(result.timedOut ? { timed_out: `超过 ${seconds} 秒，已停止` } : {}),
        output: clip(output, 4000, 12_000),
        ...(at < 0
          ? {}
          : {
              changed_files: clip(result.output.slice(at + CHANGED.length).trim(), 600, 600),
              violation:
                '技术方案确认之前只能读代码，这条命令却改动了工作区的文件。现在把这些改动还原（git checkout -- <文件>，新建的文件删除），然后继续读代码、提交方案。',
            }),
      }),
      isError: result.code !== 0 || at >= 0,
    };
  }

  /** Which of the paths exist in the component's checkout, in the order given. */
  async exists(pack: HubPack, component: HubRole, paths: string[], signal?: AbortSignal): Promise<boolean[]> {
    const part = pack.manifest.components[component];
    if (!part) throw new Error(`业务「${pack.manifest.name}」没有登记 ${component} 组件`);
    const result = await this.remote(
      part,
      'cd "$1" || exit 1; shift; for file in "$@"; do if [ -e "$file" ]; then echo ATHENA-1; else echo ATHENA-0; fi; done',
      paths,
      60,
      signal,
    );
    const found = result.output.split('\n').filter((row) => /^ATHENA-[01]$/.test(row));
    if (result.code !== 0 || found.length !== paths.length)
      throw new Error(`没能在工作区里核对文件：${clip(result.output, 300, 600)}`);
    return found.map((row) => row === 'ATHENA-1');
  }

  private async write(
    part: HubComponent,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    watch?: SandboxActivity,
  ) {
    const file = typeof args.path === 'string' ? args.path.trim() : '';
    const segments = file.split('/');
    if (
      !file ||
      file.length > 400 ||
      file.startsWith('/') ||
      /[\0\n\r]/.test(file) ||
      segments.some((item) => !item || item === '.' || item === '..') ||
      segments[0] === '.git'
    )
      return { text: '路径必须是仓库内的相对路径', isError: true };
    if (typeof args.content !== 'string' || args.content.length > 600_000)
      return { text: '文件内容无效或过大', isError: true };
    const result = await this.remote(
      part,
      'cd "$1" && mkdir -p "$(dirname "$2")" && cat > "$2" && wc -c < "$2"',
      [file],
      60,
      signal,
      args.content,
      watch,
    );
    if (result.code === 0) watch?.files([file]);
    return result.code === 0
      ? {
          text: JSON.stringify({
            written: file,
            bytes: Number(result.output.trim()) || 0,
            next: '所有文件写完后调用 workbench_code_apply 让改动生效。',
          }),
        }
      : { text: `写入失败：${clip(result.output, 500, 1500)}`, isError: true };
  }

  private async apply(part: HubComponent, signal?: AbortSignal, watch?: SandboxActivity) {
    if (!part.apply?.length)
      return {
        text: JSON.stringify({ applied: true, note: part.note ?? '这个组件没有登记生效步骤', next: AFTER_APPLY }),
      };
    const steps: Array<{ exit_code: number | null; output: string }> = [];
    for (const [index, command] of part.apply.entries()) {
      const result = await this.remote(
        part,
        'cd "$1" && exec sh -c "$2"',
        [command],
        900,
        signal,
        undefined,
        watch,
        `让改动生效（${index + 1}/${part.apply.length}）`,
      );
      steps.push({ exit_code: result.code, output: clip(result.output, 1500, 6000) });
      if (result.code !== 0)
        return { text: JSON.stringify({ applied: false, failed_step: steps.length, steps }), isError: true };
    }
    return { text: JSON.stringify({ applied: true, steps, next: AFTER_APPLY }) };
  }

  private async publish(
    part: HubComponent,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    watch?: SandboxActivity,
  ) {
    const message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!message || message.length > 2000) return { text: '请给出提交说明', isError: true };
    const topic =
      (typeof args.topic === 'string' ? args.topic : '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 30) || 'change';
    const day = (this.options.now?.() ?? new Date()).toISOString().slice(0, 10).replace(/-/g, '');
    const fresh = `athena/${topic}-${day}-${randomBytes(2).toString('hex')}`;
    const options = (part.pushOptions ?? []).filter((item) => /^[A-Za-z0-9._=-]+$/.test(item));
    // The merge request is asked for with the push, so the server makes it under the workspace's
    // own Git identity and no token is needed on this machine.
    const title = message.split('\n')[0].replace(/[\0-\x1f]/g, ' ').trim().slice(0, 200);
    if (part.mergeRequest)
      options.push(
        'merge_request.create',
        `merge_request.target=${part.mergeRequest.target}`,
        `merge_request.title=${part.mergeRequest.draft ? 'Draft: ' : ''}${title}`,
        'merge_request.description=由 Athena 根据页面上确认的需求和方案创建，供评审，不会自动合并。',
      );
    const kept = (part.keepLocal ?? []).filter((item) => !/^[:\-/]|\.\./.test(item));
    const result = await this.remote(
      part,
      PUBLISH,
      [message, fresh, ...options, '--', ...kept.map((item) => `:(exclude)${item}`)],
      300,
      signal,
      undefined,
      watch,
      '提交并推送到 athena/ 分支',
    );
    const lines = result.output.split('\n');
    const at = lines.findIndex((line) => line.startsWith('ATHENA '));
    if (result.code !== 0 || at < 0)
      return { text: `提交或推送失败：${clip(result.output, 500, 2500)}`, isError: true };
    if (lines[at] === 'ATHENA nothing')
      return { text: JSON.stringify({ published: false, reason: '这个组件里没有可提交的改动' }) };
    const field = (name: string) =>
      lines.find((line, index) => index > at && line.startsWith(name + ' '))?.slice(name.length + 1);
    const branch = field('branch');
    // GitLab answers a push with the merge request it opened, or, when none was asked for, with
    // the address for opening one.
    const opened = /https?:\/\/\S*\/merge_requests\/\d+/.exec(result.output)?.[0];
    const mergeRequest = opened ?? /https?:\/\/\S*\/merge_requests\/new\?\S+/.exec(result.output)?.[0];
    return {
      text: JSON.stringify({
        published: true,
        repository: part.repository,
        branch,
        commit: field('commit'),
        // The server's own messages arrive among these lines; only git's name-status rows count.
        files: lines.filter((line) => /^[A-Z]\d*\t/.test(line)),
        ...(branch && /^https?:\/\//.test(part.repository)
          ? { web: `${part.repository.replace(/\.git$/, '')}/-/tree/${branch}` }
          : {}),
        ...(mergeRequest ? { merge_request: mergeRequest, merge_request_opened: !!opened } : {}),
        next: '把分支、合并请求地址和预览地址告诉用户，然后调用 workbench_browser_guide，带用户在页面上亲手用一遍新功能。',
      }),
    };
  }
}
