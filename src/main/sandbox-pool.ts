import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  LocalSandbox,
  localSandboxTools,
  type SandboxArtifact,
  type SandboxCallContext,
  type LocalSandboxUpdate,
} from './local-sandbox';
import { redact } from './sandbox-client';
import {
  defaultSandboxPolicy,
  makeRoom,
  normalizePolicy,
  planRecycle,
  recycleTimes,
  type RecycleItem,
} from './sandbox-recycle';
import {
  sandboxEnvironment,
  type CoderTemplateView,
  type LocalSandboxView,
  type SandboxCoderState,
  type SandboxInstanceView,
  type SandboxInstancesState,
  type SandboxTarget,
} from '../shared/sandbox';

const targets: SandboxTarget[] = ['default', 'frontend', 'backend'];
const isTarget = (value: unknown): value is SandboxTarget =>
  targets.includes(value as SandboxTarget);
export const sandboxNames: Record<SandboxTarget, string> = {
  default: '默认沙箱',
  frontend: '前端沙箱',
  backend: '后端沙箱',
};
const MAX_USER_INSTANCES = 20;
const instanceName = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u;
const statusNames: Record<SandboxInstanceView['status'], string> = {
  starting: '启动中',
  running: '运行中',
  stopped: '已停止',
  failed: '启动失败',
};

export const sandboxPoolTools = localSandboxTools.map((tool) => ({
  ...tool,
  inputSchema: {
    ...tool.inputSchema,
    properties: {
      ...(tool.inputSchema as { properties: Record<string, unknown> }).properties,
      target: {
        type: 'string',
        enum: ['default', 'frontend', 'backend'],
        description:
          '独立沙箱：default 为原有 Node 环境；frontend 提供 Node/Git；backend 提供 Java 21/Maven/Node/Git。每次调用必须使用同一目标。',
      },
      sandbox: {
        type: 'string',
        maxLength: 40,
        description:
          '用户在「设置 › 沙箱」创建的实例名称。用户点名某个实例时填写并省略 target；可用实例见 athena_sandbox_status。实例可以是本机 Docker 容器，也可以是 Coder 工作区；Coder 实例里没有 /workspace，命令从工作区主目录开始，文件和产物路径相对主目录。',
      },
    },
  },
}));

/** One sandbox the host keeps track of: a container plus its files, wherever it came from. */
interface SandboxRecord {
  /** `sbx_…` for the user's own, `<conversation>:<target>` for an agent's, `legacy:<container>`. */
  id: string;
  name: string;
  runtime: SandboxTarget;
  origin: SandboxInstanceView['origin'];
  conversationId?: string;
  /** The Docker container, or the Coder workspace. */
  container: string;
  /** Absent for a container on this Mac. */
  provider?: 'coder';
  /** The Coder template the workspace is created from. */
  template?: CoderTemplateView;
  createdAt: number;
  lastUsedAt: number;
  keep: boolean;
}
/**
 * A Coder workspace Athena did not create and only uses, such as the one a business keeps its
 * code and its running service in. It is on the list and its work shows like any sandbox's, but
 * it is no record: nothing saves, recycles, starts, stops or removes it, and the sandbox tools
 * cannot be pointed at it by name.
 */
interface BoundSandbox {
  id: string;
  name: string;
  workspace: string;
  runtime: SandboxTarget;
  createdAt: number;
  lastUsedAt: number;
}
/** How whoever runs commands in a bound workspace reports them, see `SandboxPool.activity`. */
export interface SandboxActivity {
  connection(status: 'connecting' | 'ready' | 'failed'): void;
  started(id: string, command: string): void;
  output(stream: 'stdout' | 'stderr', text: string): void;
  finished(id: string, command: string, exitCode: number | null): void;
  files(paths: string[]): void;
}
const isRecord = (value: any): value is SandboxRecord =>
  typeof value?.id === 'string' &&
  typeof value.name === 'string' &&
  typeof value.container === 'string' &&
  isTarget(value.runtime) &&
  ['user', 'agent', 'legacy'].includes(value.origin) &&
  (value.provider === undefined || value.provider === 'coder') &&
  Number.isFinite(value.createdAt) &&
  Number.isFinite(value.lastUsedAt);

export type SandboxBackend = Pick<
  LocalSandbox,
  | 'prefix'
  | 'containerName'
  | 'open'
  | 'containers'
  | 'workspaces'
  | 'release'
  | 'call'
  | 'cancelTurn'
  | 'dispose'
>;
/** The Coder deployment the user connected, as far as the pool needs it. */
export interface SandboxPoolCoder {
  /** `template` tells which Coder template a sandbox, by id, is created from. */
  backend(
    onUpdate: (update: LocalSandboxUpdate) => void,
    template: (id: string) => string | undefined,
  ): SandboxBackend & { forget?: () => Promise<void> };
  /** The stored connection; no request is made for it. */
  connection(): Pick<SandboxCoderState, 'connected' | 'origin' | 'username' | 'insecure'>;
  templates(): Promise<CoderTemplateView[]>;
  /** The state of workspaces by name, `running` or anything else, for those that exist. */
  states?(names: string[]): Promise<Map<string, string>>;
}
export interface SandboxPoolOptions {
  coder?: SandboxPoolCoder;
  /** Conversations that still exist; a sandbox left by any other can only be removed. */
  conversations?: () => string[];
  /** True while something outside the pool depends on the sandbox, e.g. its preview in a tab. */
  held?: (instance: SandboxInstanceView) => boolean;
  onInstances?: (state: SandboxInstancesState) => void;
  /** A sandbox is gone; `key` is what its conversation called it (see `sandboxKey`). */
  onRemoved?: (conversationId: string | undefined, key: string) => void;
  now?: () => number;
  backend?: (
    target: SandboxTarget,
    onUpdate: (update: LocalSandboxUpdate) => void,
  ) => SandboxBackend;
}

/**
 * Every sandbox of this profile: the ones agents open per conversation and the ones the user
 * creates by name. The pool also recycles them: idle ones stop, unused ones are removed.
 */
export class SandboxPool {
  private entries = new Map<SandboxTarget, SandboxBackend>();
  private coderEntry?: ReturnType<SandboxPoolCoder['backend']>;
  private views = new Map<string, LocalSandboxView>();
  private records = new Map<string, SandboxRecord>();
  private bound = new Map<string, BoundSandbox>();
  /** The last reported state per bound workspace; kept apart from `containers`, whose names are Athena's own. */
  private boundStates = new Map<string, string>();
  /**
   * The last reported state per container and per Coder workspace; refreshed before anything
   * is recycled. Only `running` is told apart from the rest.
   */
  private containers = new Map<string, string>();
  private docker: SandboxInstancesState['docker'] = { available: true };
  private coder: Pick<SandboxCoderState, 'available' | 'message' | 'templates'> = {
    available: false,
    templates: [],
  };
  /** Recycling that failed is not tried again before this time. */
  private retryAfter = new Map<string, number>();
  private policy = defaultSandboxPolicy;
  private starting = new Map<string, AbortController>();
  /** Tool calls in progress per sandbox: such a sandbox is in use from their first moment. */
  private calls = new Map<string, number>();
  /** Sandboxes given a running place whose container Docker does not report as running yet. */
  private placed = new Map<string, number>();
  private reservations: Promise<void> = Promise.resolve();
  /** Stops and removals in progress; whoever wants the sandbox next waits for them. */
  private releasing = new Map<string, Promise<void>>();
  private failures = new Map<string, string>();
  /** The conversation that last used each of the user's instances. */
  private callers = new Map<string, string>();
  private writes: Promise<void> = Promise.resolve();
  private sweepTimer?: NodeJS.Timeout;
  private saveTimer?: NodeJS.Timeout;
  private publishTimer?: NodeJS.Timeout;
  private sweeping = false;
  private closed = false;
  constructor(
    private directory: string,
    private program: string,
    private onArtifact: (turnId: string, artifact: SandboxArtifact) => void,
    private onChange: (state: LocalSandboxView) => void = () => {},
    private options: SandboxPoolOptions = {},
  ) {}
  private get file() {
    return path.join(this.directory, 'instances.json');
  }
  private now() {
    return this.options.now?.() ?? Date.now();
  }

  /**
   * Reads the saved list. Docker and Coder are consulted afterwards, so a slow answer from
   * either never delays startup.
   */
  async load() {
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      this.policy = normalizePolicy(saved.policy);
      for (const record of Array.isArray(saved.instances) ? saved.instances : [])
        if (isRecord(record))
          this.records.set(record.id, { ...record, keep: record.keep === true });
    } catch {
      // No list yet, or an unreadable one: whatever is on disk is picked up again below.
    }
    this.sweepTimer = setInterval(() => void this.sweep().catch(() => {}), 60_000);
    this.sweepTimer.unref();
    void this.reconcile().catch(() => {});
  }
  /** Brings the list in line with Docker, Coder and the disk, then recycles what is already due. */
  async reconcile() {
    await this.refresh();
    await this.adopt();
    await this.sweep();
    this.publish();
  }
  /** Asks Docker and Coder what exists. One that does not answer keeps its last known states. */
  private async refresh() {
    await Promise.all([this.refreshDocker(), this.refreshCoder()]);
  }
  private replaceStates(coder: boolean, states: Iterable<[string, string]>) {
    const prefix = this.coderEntry?.prefix;
    const isCoder = (name: string) => prefix !== undefined && name.startsWith(prefix);
    for (const name of [...this.containers.keys()])
      if (isCoder(name) === coder) this.containers.delete(name);
    for (const [name, state] of states) this.containers.set(name, state);
  }
  private async refreshDocker() {
    try {
      const prefixes = targets.map((target) => this.backend(target).prefix);
      const found = [...(await this.backend('default').containers())].filter(([name]) =>
        prefixes.some((prefix) => name.startsWith(prefix)),
      );
      this.replaceStates(false, found);
      this.docker = { available: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      this.docker = {
        available: false,
        message: /Cannot connect to the Docker daemon|docker daemon running/i.test(message)
          ? 'Docker 没有运行，请启动 Docker Desktop'
          : message || 'Docker 不可用',
      };
    }
  }
  private async refreshCoder() {
    const source = this.options.coder;
    if (!source?.connection().connected) {
      this.coder = { available: false, templates: [] };
      return;
    }
    try {
      const [found, templates] = await Promise.all([
        this.coderBackend().containers(),
        source.templates(),
      ]);
      this.replaceStates(true, found);
      if (this.bound.size && source.states)
        this.boundStates = await source.states(
          [...this.bound.values()].map((item) => item.workspace),
        );
      this.coder = { available: true, templates };
    } catch (error) {
      this.coder = {
        available: false,
        message: error instanceof Error && error.message ? error.message : 'Coder 不可用',
        templates: this.coder.templates,
      };
    }
  }
  /** Whether the place a sandbox lives in answered the last time: nothing is recycled blind. */
  private reachable(record: SandboxRecord) {
    return record.provider === 'coder' ? this.coder.available : this.docker.available;
  }
  /**
   * Lists sandboxes that exist without being on the list, such as those made by versions
   * that never recycled anything. They are not deleted here: they get the usual retention
   * period, during which the user can see and remove them.
   */
  private async adopt() {
    const known = new Set([...this.records.values()].map((record) => record.container));
    const conversations = this.options.conversations?.() ?? [];
    let changed = false;
    for (const target of targets) {
      const backend = this.backend(target);
      const expected = new Map(conversations.map((id) => [backend.containerName(id), id]));
      const found = new Set([
        ...(await backend.workspaces()),
        ...[...this.containers.keys()].filter((name) => name.startsWith(backend.prefix)),
      ]);
      for (const container of found) {
        if (known.has(container)) continue;
        const conversationId = expected.get(container);
        const record: SandboxRecord = {
          id: conversationId ? `${conversationId}:${target}` : `legacy:${container}`,
          name: conversationId ? sandboxNames[target] : '已删除对话的沙箱',
          runtime: target,
          origin: conversationId ? 'agent' : 'legacy',
          conversationId,
          container,
          createdAt: this.now(),
          lastUsedAt: this.now(),
          keep: false,
        };
        this.records.set(record.id, record);
        changed = true;
      }
    }
    // Workspaces this profile created whose record was lost. Their names carry an id that only
    // this profile has, so nothing else in the Coder account is ever listed here.
    const prefix = this.coderEntry?.prefix;
    for (const container of prefix ? [...this.containers.keys()] : []) {
      if (!container.startsWith(prefix!) || known.has(container)) continue;
      this.records.set(`legacy:${container}`, {
        id: `legacy:${container}`,
        name: '未登记的 Coder 沙箱',
        runtime: 'default',
        provider: 'coder',
        origin: 'legacy',
        container,
        createdAt: this.now(),
        lastUsedAt: this.now(),
        keep: false,
      });
      changed = true;
    }
    if (changed) await this.save();
  }

  private backend(target: SandboxTarget) {
    let entry = this.entries.get(target);
    if (!entry) {
      const onUpdate = (update: LocalSandboxUpdate) => this.update(target, update);
      const runtime =
        target === 'default'
          ? undefined
          : {
              image: target === 'frontend' ? 'athena-sandbox-node:1' : 'athena-sandbox-java:1',
              dockerfile: path.join(
                path.dirname(this.program),
                'sandbox-images',
                target === 'frontend' ? 'node.Dockerfile' : 'java.Dockerfile',
              ),
            };
      entry =
        this.options.backend?.(target, onUpdate) ??
        new LocalSandbox(
          target === 'default' ? this.directory : path.join(this.directory, target),
          this.program,
          this.onArtifact,
          runtime,
          onUpdate,
        );
      this.entries.set(target, entry);
    }
    return entry;
  }
  private coderBackend() {
    const source = this.options.coder;
    if (!source) throw new Error('这个版本没有启用 Coder 沙箱');
    this.coderEntry ??= source.backend(
      (update) => this.update('default', update),
      (id) => this.records.get(id)?.template?.id,
    );
    return this.coderEntry;
  }
  private backendOf(record: SandboxRecord) {
    return record.provider === 'coder' ? this.coderBackend() : this.backend(record.runtime);
  }
  private backends() {
    return [...this.entries.values(), ...(this.coderEntry ? [this.coderEntry] : [])];
  }
  state(conversationId: string) {
    return [...this.views.values()].filter((view) => view.conversationId === conversationId);
  }
  /** Name and environment of what a conversation calls `key` (see `sandboxKey`). */
  describe(key: string) {
    const bound = this.bound.get(key);
    if (bound) return { name: bound.name, runtime: bound.runtime, provider: 'coder' as const };
    const record = this.records.get(key);
    if (record?.origin === 'user') return { name: record.name, runtime: record.runtime, provider: record.provider ?? 'docker' };
    return isTarget(key) ? { name: sandboxNames[key], runtime: key, provider: 'docker' as const } : undefined;
  }
  private update(target: SandboxTarget, update: LocalSandboxUpdate) {
    // The user's instances run under their own id; an agent's under its conversation's.
    const bound = this.bound.get(update.conversationId);
    const instance = this.records.get(update.conversationId) ?? bound;
    const key = instance ? instance.id : update.conversationId + ':' + target;
    const state: LocalSandboxView = this.views.get(key) ?? {
      conversationId: instance ? '' : update.conversationId,
      target,
      ...(instance ? { instance: instance.id } : {}),
      connection: 'connecting',
      lines: [],
    };
    if (instance) state.conversationId = this.callers.get(instance.id) ?? state.conversationId;
    const line = (kind: LocalSandboxView['lines'][number]['kind'], text: string) => {
      for (const value of redact(text)
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
        .split(/\r?\n/)
        .filter(Boolean))
        state.lines.push({ kind, text: value.slice(-1200) });
      state.lines = state.lines.slice(-60);
    };
    if (update.type === 'connection') {
      state.name = update.name;
      state.connection = update.status === 'idle' ? 'closed' : update.status;
      if (update.status === 'ready') {
        if (bound) this.boundStates.set(bound.workspace, 'running');
        else this.containers.set(update.name, 'running');
      }
    } else if (update.type === 'preview')
      state.service = { status: update.status, url: update.url };
    else if (update.type === 'files')
      line('status', `已写入 ${update.paths.length} 个文件：${update.paths.join('、')}`);
    else if (update.type === 'service-command') {
      state.command = undefined;
      state.service = { ...state.service, status: 'starting' };
      line('command', '启动服务：' + update.command);
    } else if (update.type === 'event') {
      const event = update.data;
      if (event.type === 'command.state') {
        if (state.command?.id !== event.command.id) line('command', '$ ' + event.command.command);
        if (
          event.command.status !== 'running' &&
          (state.command?.id !== event.command.id || state.command?.status !== event.command.status)
        )
          line(
            'status',
            event.command.exitCode === undefined
              ? event.command.status
              : `退出码 ${event.command.exitCode}`,
          );
        state.command = { ...event.command, command: redact(event.command.command) };
      } else if (event.type === 'command.output') line(event.stream, event.text);
      else if (event.type === 'service.state') {
        if (event.service.status === 'starting') state.command = undefined;
        state.service = { ...state.service, status: event.service.status };
      }
      // A command that is still producing output keeps its sandbox in use.
      const record = this.records.get(key);
      if (record && event.type.startsWith('command.') && this.now() - record.lastUsedAt > 15_000)
        this.touch(record);
      if (bound) bound.lastUsedAt = this.now();
    }
    this.views.set(key, state);
    this.onChange(structuredClone(state));
    this.publish();
  }

  private present(record: SandboxRecord): SandboxInstanceView {
    const view = this.views.get(record.id);
    const starting = this.starting.has(record.id);
    const running = this.containers.get(record.container) === 'running';
    const message = this.failures.get(record.id);
    return {
      id: record.id,
      name: record.name,
      provider: record.provider ?? 'docker',
      runtime: record.runtime,
      template: record.template?.name,
      origin: record.origin,
      conversationId: record.conversationId ?? this.callers.get(record.id),
      createdAt: record.createdAt,
      lastUsedAt: record.lastUsedAt,
      keep: record.keep,
      status: starting ? 'starting' : running ? 'running' : message ? 'failed' : 'stopped',
      busy:
        starting ||
        this.calls.has(record.id) ||
        view?.connection === 'connecting' ||
        (running && (view?.command?.status === 'running' || view?.service?.status === 'starting')),
      message,
      previewUrl: running && view?.service?.status === 'healthy' ? view.service.url : undefined,
      ...recycleTimes({ ...record, running }, this.policy),
    };
  }
  private presentBound(item: BoundSandbox): SandboxInstanceView {
    const view = this.views.get(item.id);
    const running = this.boundStates.get(item.workspace) === 'running';
    return {
      id: item.id,
      name: item.name,
      provider: 'coder',
      runtime: item.runtime,
      origin: 'user',
      conversationId: this.callers.get(item.id),
      createdAt: item.createdAt,
      lastUsedAt: item.lastUsedAt,
      keep: true,
      external: true,
      status: running ? 'running' : view?.connection === 'connecting' ? 'starting' : 'stopped',
      busy: view?.connection === 'connecting' || (running && view?.command?.status === 'running'),
    };
  }
  /**
   * Makes known the workspaces Athena uses without owning. The whole set is given each time;
   * one that is no longer in it leaves the list, and nothing happens to the workspace itself.
   */
  bind(items: Array<{ name: string; workspace: string; runtime: SandboxTarget }>) {
    const next = new Map<string, BoundSandbox>();
    for (const item of items) {
      const id = `bound:${item.workspace}`;
      next.set(id, {
        // Not used yet since Athena started: 0, so the list does not claim a use that never was.
        ...(this.bound.get(id) ?? { createdAt: this.now(), lastUsedAt: 0 }),
        id,
        ...item,
      });
    }
    for (const id of this.bound.keys()) if (!next.has(id)) this.views.delete(id);
    this.bound = next;
    this.publish();
  }
  /** Whether a bound workspace was running the last time anything was heard of it. */
  boundRunning(workspace: string) {
    return this.boundStates.get(workspace) === 'running';
  }
  /**
   * For whoever runs commands in a bound workspace: what they report shows in the conversation
   * the way any sandbox's work does, and the workspace counts as in use by that conversation.
   */
  activity(workspace: string, conversationId: string): SandboxActivity | undefined {
    const item = this.bound.get(`bound:${workspace}`);
    if (!item) return undefined;
    this.callers.set(item.id, conversationId);
    const view = this.views.get(item.id);
    if (view) view.conversationId = conversationId;
    // The same updates a sandbox's own program sends, so one piece of code draws both.
    const send = (update: Record<string, unknown>) =>
      this.update(item.runtime, { conversationId: item.id, ...update } as unknown as LocalSandboxUpdate);
    const state = (id: string, command: string, status: string, exitCode?: number) =>
      send({ type: 'event', data: { type: 'command.state', command: { id, command, status, exitCode } } });
    return {
      connection: (status) => send({ type: 'connection', status, name: item.workspace }),
      started: (id, command) => state(id, command, 'running'),
      output: (stream, text) => send({ type: 'event', data: { type: 'command.output', stream, text } }),
      finished: (id, command, exitCode) =>
        state(id, command, exitCode === 0 ? 'succeeded' : 'failed', exitCode ?? undefined),
      files: (paths) => send({ type: 'files', paths }),
    };
  }
  private snapshot(): SandboxInstancesState {
    return {
      docker: this.docker,
      coder: { ...this.coder, ...this.connection() },
      policy: this.policy,
      instances: [
        ...[...this.bound.values()].map((item) => this.presentBound(item)),
        ...[...this.records.values()]
          .sort((a, b) => b.createdAt - a.createdAt)
          .map((record) => this.present(record)),
      ],
    };
  }
  private connection() {
    return this.options.coder?.connection() ?? { connected: false };
  }
  /**
   * The sandboxes as the recycling rules see them. With `known`, one whose Docker or Coder
   * did not answer is left out of every decision: it is neither counted nor touched.
   */
  private items(known = true): RecycleItem[] {
    return [...this.records.values()].map((record) => {
      const view = this.present(record);
      const blind = known && !this.reachable(record);
      return {
        id: record.id,
        lastUsedAt: record.lastUsedAt,
        keep: record.keep,
        running: !blind && (view.status === 'running' || this.placed.has(record.id)),
        busy: view.busy,
        held:
          blind ||
          (this.retryAfter.get(record.id) ?? 0) > this.now() ||
          (this.options.held?.(view) ?? false),
      };
    });
  }
  async instances(refresh = false) {
    if (refresh) await this.refresh();
    return this.snapshot();
  }
  /** For the agent: the instances the user made, so it can use one the user names. */
  prompt() {
    const users = this.snapshot().instances.filter((instance) => instance.origin === 'user');
    if (!users.length) return '';
    return `<athena_sandboxes>\n用户在「设置 › 沙箱」创建的实例：${users
      .map(
        (instance) =>
          `「${instance.name}」（${sandboxEnvironment(instance)}，${statusNames[instance.status]}）`,
      )
      .join(
        '、',
      )}。用户点名其中一个时，在 athena_sandbox_* 的 sandbox 参数填它的名称并省略 target；已停止的实例会在调用时自动启动，文件仍在。未点名时照常使用 target。${
      users.some((instance) => instance.provider === 'coder')
        ? '标为 Coder 的实例是 Coder 工作区：没有 /workspace，命令从工作区主目录开始，文件和产物路径相对主目录，可用工具取决于它的模板。'
        : ''
    }闲置的沙箱会被停止，长期不用的会连同文件一起回收，需要留存的结果用 athena_sandbox_artifact 导出。\n</athena_sandboxes>`;
  }

  private record(id: unknown) {
    if (typeof id === 'string' && this.bound.has(id))
      throw new Error('这是业务自己的沙箱，Athena 只使用它，不启动、停止或删除');
    const record = typeof id === 'string' ? this.records.get(id) : undefined;
    if (!record) throw new Error('找不到这个沙箱，它可能已被回收');
    return record;
  }
  private touch(record: SandboxRecord) {
    record.lastUsedAt = this.now();
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.save().catch(() => {}), 1000);
    this.publish();
  }
  private publish() {
    if (this.publishTimer || !this.options.onInstances) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      if (!this.closed) this.options.onInstances?.(this.snapshot());
    }, 100);
  }
  private save() {
    clearTimeout(this.saveTimer);
    const json = JSON.stringify(
      { version: 1, policy: this.policy, instances: [...this.records.values()] },
      null,
      2,
    );
    this.writes = this.writes
      .catch(() => {})
      .then(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await writeFile(`${this.file}.tmp`, json, { mode: 0o600 });
        await rename(`${this.file}.tmp`, this.file);
      });
    return this.writes;
  }

  private count(map: Map<string, number>, id: string, by: 1 | -1) {
    const next = (map.get(id) ?? 0) + by;
    if (next > 0) map.set(id, next);
    else map.delete(id);
  }
  /**
   * Gives a sandbox that is about to start one of the running places, to be handed back
   * through `placed` once the start is over. One request at a time: two sandboxes starting
   * together would otherwise each count the same free place.
   */
  private reserve(record: SandboxRecord) {
    const run = this.reservations.catch(() => {}).then(() => this.place(record));
    this.reservations = run;
    return run;
  }
  private async place(record: SandboxRecord) {
    if (this.containers.get(record.container) !== 'running') await this.makeRoom(record);
    this.count(this.placed, record.id, 1);
  }
  private async makeRoom(record: SandboxRecord) {
    const room = () =>
      makeRoom(
        this.items().filter((item) => item.id !== record.id),
        this.policy,
        this.now(),
      );
    if (!room().full && !room().evict) return;
    // The cached states may still count sandboxes that were stopped outside Athena.
    await this.refresh();
    const { full, evict } = room();
    if (full)
      throw new Error(
        `同时运行的沙箱已达上限（${this.policy.maxRunning} 个），而且都在使用中。请先在「设置 › 沙箱」停止一个，或调高上限。`,
      );
    if (evict) await this.release(this.records.get(evict)!, false);
  }
  /** Stops or removes a sandbox; a second request for the same one waits for the first. */
  private release(record: SandboxRecord, remove: boolean) {
    this.starting.get(record.id)?.abort();
    const run: Promise<void> = (this.releasing.get(record.id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => (this.records.get(record.id) === record ? this.end(record, remove) : undefined))
      .finally(() => {
        if (this.releasing.get(record.id) === run) this.releasing.delete(record.id);
      });
    this.releasing.set(record.id, run);
    return run;
  }
  private async end(record: SandboxRecord, remove: boolean) {
    await this.backendOf(record).release(record.container, remove);
    this.retryAfter.delete(record.id);
    const view = this.views.get(record.id);
    if (remove) {
      this.containers.delete(record.container);
      this.records.delete(record.id);
      this.views.delete(record.id);
      this.failures.delete(record.id);
      this.options.onRemoved?.(
        record.conversationId ?? this.callers.get(record.id),
        record.origin === 'user' ? record.id : record.runtime,
      );
      this.callers.delete(record.id);
    } else {
      if (this.containers.has(record.container)) this.containers.set(record.container, 'exited');
      if (view) {
        view.connection = 'closed';
        view.command = undefined;
        view.service = undefined;
        this.onChange(structuredClone(view));
      }
    }
    this.publish();
  }

  /** A new sandbox of the user's: on Coder when `template` names one, else a local container. */
  async create(name: unknown, runtime: unknown, template?: unknown) {
    const title = typeof name === 'string' ? name.trim() : '';
    if (!instanceName.test(title))
      throw new Error('名称需为 1–40 个字符，可用文字、数字、空格和 . _ -');
    let coder: CoderTemplateView | undefined;
    if (template !== undefined) {
      if (!this.connection().connected)
        throw new Error('尚未连接 Coder，请先在「设置 › 沙箱」填写地址和令牌');
      await this.refreshCoder();
      if (!this.coder.available) throw new Error(this.coder.message ?? 'Coder 不可用');
      coder = this.coder.templates.find((item) => item.id === template);
      if (!coder) throw new Error('找不到这个 Coder 模板，它可能已被移除');
      runtime = 'default';
    }
    if (!isTarget(runtime)) throw new Error('未知的沙箱环境');
    return this.createInstance(title, runtime, coder);
  }
  async createPersonalCoder(preferredTemplate?: unknown) {
    const records = [...this.records.values()].filter((record) => record.origin === 'user');
    if (
      !this.connection().connected ||
      !this.coder.available ||
      records.some((record) => record.provider === 'coder')
    )
      return this.snapshot();
    const templates = this.coder.templates;
    const template = templates.find((item) => item.name === preferredTemplate)
      ?? (templates.length === 1 ? templates[0] : undefined);
    if (!template) return this.snapshot();
    let name = '个人沙箱';
    for (let i = 2; records.some((record) => record.name === name); i++) name = `个人沙箱 ${i}`;
    return this.createInstance(name, 'default', template);
  }
  private async createInstance(title: string, runtime: SandboxTarget, coder?: CoderTemplateView) {
    const users = [...this.records.values()].filter((record) => record.origin === 'user');
    if (users.some((record) => record.name.toLowerCase() === title.toLowerCase()))
      throw new Error(`已有名为「${title}」的沙箱`);
    if (users.length >= MAX_USER_INSTANCES)
      throw new Error(`最多保留 ${MAX_USER_INSTANCES} 个自建沙箱，请先删除不再使用的`);
    const id = 'sbx_' + randomBytes(4).toString('hex');
    this.records.set(id, {
      id,
      name: title,
      runtime,
      origin: 'user',
      container: (coder ? this.coderBackend() : this.backend(runtime)).containerName(id),
      ...(coder ? { provider: 'coder' as const, template: coder } : {}),
      createdAt: this.now(),
      lastUsedAt: this.now(),
      keep: false,
    });
    await this.save();
    // Building the image can take minutes; the list shows the progress and any failure.
    void this.start(id).catch(() => {});
    return this.snapshot();
  }
  async start(id: unknown): Promise<SandboxInstancesState> {
    const record = this.record(id);
    if (record.origin === 'legacy') throw new Error('这个沙箱的对话已不存在，只能删除');
    const leaving = this.releasing.get(record.id);
    if (leaving) {
      await leaving.catch(() => {});
      return this.start(id);
    }
    if (this.starting.has(record.id)) return this.snapshot();
    const abort = new AbortController();
    this.starting.set(record.id, abort);
    this.failures.delete(record.id);
    this.publish();
    let placed = false;
    try {
      await this.reserve(record);
      placed = true;
      await this.backendOf(record).open({
        conversationId: record.origin === 'user' ? record.id : record.conversationId!,
        turnId: 'open-' + record.id,
        signal: abort.signal,
      });
      this.containers.set(record.container, 'running');
      this.touch(record);
    } catch (error) {
      if (!abort.signal.aborted)
        this.failures.set(record.id, error instanceof Error ? error.message : '沙箱启动失败');
      throw error;
    } finally {
      if (placed) this.count(this.placed, record.id, -1);
      this.starting.delete(record.id);
      this.publish();
    }
    return this.snapshot();
  }
  async stop(id: unknown) {
    await this.release(this.record(id), false);
    return this.snapshot();
  }
  /** Deletes the container and every file in the sandbox. */
  async remove(id: unknown) {
    await this.release(this.record(id), true);
    await this.save();
    return this.snapshot();
  }
  async keep(id: unknown, keep: unknown) {
    this.record(id).keep = keep === true;
    await this.save();
    this.publish();
    return this.snapshot();
  }
  async setPolicy(policy: unknown) {
    this.policy = normalizePolicy({ ...this.policy, ...(policy as object) });
    await this.save();
    await this.sweep();
    this.publish();
    return this.snapshot();
  }
  /** A deleted conversation takes the sandboxes its agent opened with it. */
  async forgetConversation(conversationId: string) {
    for (const record of [...this.records.values()])
      if (record.origin === 'agent' && record.conversationId === conversationId)
        await this.release(record, true).catch(() => {
          // Docker did not answer. Keep it listed, so the retention period removes it later.
          this.records.delete(record.id);
          this.views.delete(record.id);
          const id = `legacy:${record.container}`;
          this.records.set(id, {
            ...record,
            id,
            origin: 'legacy',
            conversationId: undefined,
            name: '已删除对话的沙箱',
          });
        });
    for (const [id, caller] of this.callers) if (caller === conversationId) this.callers.delete(id);
    for (const view of this.views.values())
      if (view.instance && view.conversationId === conversationId) view.conversationId = '';
    await this.save();
    this.publish();
  }
  /**
   * Takes the Coder sandboxes off the list when the user disconnects. Their workspaces stay
   * on the deployment, where only the user can delete them now; running ones are asked to stop.
   */
  async forgetCoder() {
    for (const record of this.records.values())
      if (record.provider === 'coder') this.starting.get(record.id)?.abort();
    await this.coderEntry?.forget?.();
    for (const record of [...this.records.values()]) {
      if (record.provider !== 'coder') continue;
      this.containers.delete(record.container);
      this.records.delete(record.id);
      this.views.delete(record.id);
      this.failures.delete(record.id);
      this.retryAfter.delete(record.id);
      this.options.onRemoved?.(this.callers.get(record.id), record.id);
      this.callers.delete(record.id);
    }
    this.coder = { available: false, templates: [] };
    await this.save();
    this.publish();
  }
  /** One recycling pass; see `planRecycle` for what is due. */
  async sweep() {
    if (this.sweeping || this.closed || !this.records.size) return;
    this.sweeping = true;
    try {
      const due = (known = true) => planRecycle(this.items(known), this.policy, this.now());
      if (!due(false).stop.length && !due(false).remove.length) return;
      // Act on what Docker and Coder report now, not on what was true a while ago.
      await this.refresh();
      const plan = due();
      for (const [ids, remove] of [
        [plan.remove, true],
        [plan.stop, false],
      ] as const)
        for (const id of ids) {
          // Each stop takes a while: one that came into use in the meantime is left alone.
          const record = this.records.get(id);
          if (record && due()[remove ? 'remove' : 'stop'].includes(id))
            await this.release(record, remove).catch(() => {
              // Trying again every minute would only repeat the failure, e.g. a failing build.
              this.retryAfter.set(id, this.now() + 10 * 60_000);
            });
        }
      await this.save();
    } finally {
      this.sweeping = false;
    }
  }

  private find(name: unknown) {
    const wanted = typeof name === 'string' ? name.trim().toLowerCase() : '';
    const users = [...this.records.values()].filter((record) => record.origin === 'user');
    const record = users.find((item) => item.id === wanted || item.name.toLowerCase() === wanted);
    if (!record)
      throw new Error(
        users.length
          ? `没有名为「${String(name).slice(0, 40)}」的沙箱。可用实例：${users.map((item) => item.name).join('、')}`
          : '用户还没有创建沙箱实例；请省略 sandbox 参数，改用 target',
      );
    return record;
  }
  async call(
    name: string,
    args: Record<string, unknown>,
    context: SandboxCallContext,
  ): ReturnType<SandboxBackend['call']> {
    const { sandbox: requested, ...input } = args;
    let record: SandboxRecord | undefined;
    let target: SandboxTarget;
    if (requested !== undefined && requested !== '') {
      record = this.find(requested);
      target = record.runtime;
      this.callers.set(record.id, context.conversationId);
      const view = this.views.get(record.id);
      if (view) view.conversationId = context.conversationId;
    } else {
      const wanted = input.target ?? 'default';
      if (!isTarget(wanted)) throw new Error('未知的沙箱目标');
      target = wanted;
      record = this.records.get(`${context.conversationId}:${target}`);
    }
    if (
      name === 'athena_sandbox_exec' &&
      target === 'backend' &&
      input.timeout_seconds === undefined
    )
      input.timeout_seconds = 1200;
    const backend = record ? this.backendOf(record) : this.backend(target);
    const inner = record?.origin === 'user' ? { ...context, conversationId: record.id } : context;
    if (name === 'athena_sandbox_status') {
      const result = await backend.call(name, input, inner);
      return {
        ...result,
        text: JSON.stringify({
          ...JSON.parse(result.text),
          instances: this.snapshot()
            .instances.filter((instance) => instance.origin === 'user')
            .map((instance) => ({
              name: instance.name,
              provider: instance.provider,
              runtime: instance.provider === 'coder' ? instance.template : instance.runtime,
              status: instance.status,
            })),
        }),
      };
    }
    const leaving = this.releasing.get(record?.id ?? `${context.conversationId}:${target}`);
    if (leaving) {
      // Being stopped or removed right now: use it once that is over, or whatever replaces it.
      await leaving.catch(() => {});
      return this.call(name, args, context);
    }
    const known = !!record;
    record ??= {
      id: `${context.conversationId}:${target}`,
      name: sandboxNames[target],
      runtime: target,
      origin: 'agent',
      conversationId: context.conversationId,
      container: backend.containerName(context.conversationId),
      createdAt: this.now(),
      lastUsedAt: this.now(),
      keep: false,
    };
    this.failures.delete(record.id);
    // Listed and in use before anything is awaited, so that no recycling pass picks it now.
    this.records.set(record.id, record);
    this.count(this.calls, record.id, 1);
    let placed = false;
    try {
      await this.reserve(record);
      placed = true;
      this.records.set(record.id, record);
      this.touch(record);
      return await backend.call(name, input, inner);
    } catch (error) {
      // A first use that never got as far as a container leaves nothing to list.
      if (!known && !this.containers.has(record.container)) this.records.delete(record.id);
      throw error;
    } finally {
      this.count(this.calls, record.id, -1);
      if (placed) this.count(this.placed, record.id, -1);
      if (this.records.has(record.id)) this.touch(record);
    }
  }
  async cancelTurn(turnId: string) {
    await Promise.all(this.backends().map((entry) => entry.cancelTurn(turnId)));
  }
  async dispose() {
    this.closed = true;
    clearInterval(this.sweepTimer);
    clearTimeout(this.publishTimer);
    for (const abort of this.starting.values()) abort.abort();
    await this.save().catch(() => {});
    await Promise.all(this.backends().map((entry) => entry.dispose()));
  }
}
