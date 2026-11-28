import { useEffect, useState } from 'react';
import { Input, TextArea } from '@heroui/react';
import type { AgentId } from '../shared/types';
import {
  integrationTargets,
  type IntegrationScope,
  type ManagedIntegration,
  type McpDefinition,
  type NativeBinding,
  type SyncDirection,
  type SyncPreview,
} from '../shared/integration-library';
import { ChoiceSelect } from './ChoiceSelect';
import { ActionButton } from './ui';
import { AgentIcon } from './AgentIcon';

export const scopeOptions = [
  { value: 'project', label: '当前项目' },
  { value: 'user', label: '本机用户' },
];
export const errorText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,
    '',
  );
const cliOptions = Object.entries(integrationTargets).map(([value, label]) => ({ value, label }));
const states = {
  synced: '已同步',
  'local-changed': 'Athena 已更改',
  'native-changed': 'CLI 已更改',
  conflict: '两边均有更改',
  missing: '原生条目已移除',
  unreadable: '来源不可读',
};
export function BindingList({
  item,
  open,
  disabled,
}: {
  item: ManagedIntegration;
  open: (b: NativeBinding) => void;
  disabled: boolean;
}) {
  const [results, setResults] = useState<Record<string, string>>({});
  const [pending, setPending] = useState('');
  async function check(b: NativeBinding) {
    const key = b.cli + ' ' + b.location;
    setPending(key);
    try {
      const status = await window.workbench.invoke<string>('integrations:verify', {
        id: item.id,
        cli: b.cli,
        scope: b.scope,
        location: b.location,
      });
      setResults((prev) => ({ ...prev, [key]: status }));
    } catch (e) {
      setResults((prev) => ({ ...prev, [key]: errorText(e) }));
    } finally {
      setPending('');
    }
  }
  return (
    <section className="library-bindings">
      <h4>已同步的 CLI</h4>
      {item.bindings.length ? (
        item.bindings.map((b) => {
          const key = b.cli + ' ' + b.location;
          const checking = pending === key;
          return (
            <div key={b.cli + b.scope + b.location} className="library-binding">
              <AgentIcon agent={b.cli} />
              <div>
                <strong>{integrationTargets[b.cli]}</strong>
                <small>
                  {b.scope === 'project' ? '当前项目' : '本机用户'} · {states[b.status]}
                </small>
                {b.reported && <code>{b.location}</code>}
                {b.reported && <small>CLI 报告的来源目录</small>}
                {b.reason && <small>{b.reason}</small>}
                <small role="status">
                  {b.status !== 'synced'
                    ? '请先核对原生配置差异'
                    : (results[key] ??
                      (item.kind === 'mcp' ? '原生连接尚未验证' : '安装包尚未核验'))}
                </small>
              </div>
              <ActionButton
                isPending={checking}
                isDisabled={disabled || b.status !== 'synced' || (Boolean(pending) && !checking)}
                onPress={() => void check(b)}
              >
                {checking ? '验证中…' : item.kind === 'mcp' ? '验证连接' : '核验安装包'}
              </ActionButton>
              <ActionButton variant="secondary" isDisabled={disabled} onPress={() => open(b)}>
                查看差异
              </ActionButton>
            </div>
          );
        })
      ) : (
        <p className="library-muted">尚未同步到原生 CLI。</p>
      )}
    </section>
  );
}
type FormProps = { busy: boolean; onDone: () => Promise<void> };
export function McpEditor({ item, busy, onDone }: { item?: ManagedIntegration } & FormProps) {
  const [name, setName] = useState(item?.name ?? ''),
    [scope, setScope] = useState<IntegrationScope>(item?.scope ?? 'project');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio'),
    [command, setCommand] = useState(''),
    [url, setUrl] = useState('');
  const [args, setArgs] = useState(''),
    [env, setEnv] = useState(''),
    [headers, setHeaders] = useState(''),
    [cwd, setCwd] = useState('');
  const [error, setError] = useState(''),
    [loading, setLoading] = useState(Boolean(item)),
    [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!item) return;
    let disposed = false;
    void window.workbench
      .invoke<McpDefinition>('integrations:edit-definition', { id: item.id })
      .then((d) => {
        if (disposed) return;
        setTransport(d.transport);
        const lines = (m: Record<string, string>) =>
          Object.values(m).some((v) => v.includes('\n'))
            ? JSON.stringify(m, null, 2)
            : Object.entries(m)
                .map(([k, v]) => k + '=' + v)
                .join('\n');
        if (d.transport === 'http') {
          setUrl(d.url);
          setHeaders(lines(d.headers));
        } else {
          setCommand(d.command);
          setArgs(
            d.args.some((a) => !a || a.includes('\n')) || d.args[0]?.startsWith('[')
              ? JSON.stringify(d.args, null, 2)
              : d.args.join('\n'),
          );
          setEnv(lines(d.env));
          setCwd(d.cwd ?? '');
        }
        setLoading(false);
      })
      .catch((e) => {
        if (!disposed) setError(errorText(e));
      });
    return () => {
      disposed = true;
    };
  }, [item]);
  const locked = busy || saving || loading;
  const dictionary = (lines: string) => {
    if (lines.trimStart().startsWith('{')) {
      try {
        return JSON.parse(lines) as Record<string, string>;
      } catch {
        throw new Error('请输入有效的 JSON 对象');
      }
    }
    const entries: Record<string, string> = Object.create(null);
    for (const line of lines.split('\n').filter(Boolean)) {
      const split = line.indexOf('=');
      const key = line.slice(0, split).trim();
      if (split <= 0 || !key || Object.hasOwn(entries, key))
        throw new Error('每行填写一个不重复的 名称=值');
      entries[key] = line.slice(split + 1);
    }
    return entries;
  };
  async function submit() {
    if (locked) return;
    setSaving(true);
    setError('');
    try {
      const definition: McpDefinition =
        transport === 'http'
          ? { transport, url: url.trim(), headers: dictionary(headers) }
          : {
              transport,
              command: command.trim(),
              args: args.trimStart().startsWith('[')
                ? JSON.parse(args)
                : args
                  ? args.split('\n')
                  : [],
              env: dictionary(env),
              ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
            };
      await window.workbench.invoke('integrations:save-mcp', {
        id: item?.id,
        revision: item?.revision,
        name: name.trim(),
        scope,
        definition,
      });
      await onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      className="library-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="library-columns">
        <label>
          服务名称
          <Input
            aria-label="服务名称"
            autoFocus={!item}
            required
            value={name}
            disabled={Boolean(item) || locked}
            onChange={(e) => setName(e.target.value)}
            placeholder="如 project-docs"
          />
        </label>
        <div className="library-field">
          <span>使用范围</span>
          <ChoiceSelect
            label="使用范围"
            value={scope}
            options={scopeOptions}
            isDisabled={Boolean(item) || locked}
            onChange={(v) => setScope(v as IntegrationScope)}
          />
        </div>
      </div>
      <div className="library-field">
        <span>连接方式</span>
        <ChoiceSelect
          label="连接方式"
          value={transport}
          options={[
            { value: 'stdio', label: '本机命令 · stdio' },
            { value: 'http', label: '远程地址 · HTTP' },
          ]}
          isDisabled={locked}
          onChange={(v) => setTransport(v as 'stdio' | 'http')}
        />
      </div>
      {transport === 'http' ? (
        <>
          <label>
            服务地址
            <Input
              aria-label="服务地址"
              required
              type="text"
              value={url}
              disabled={locked}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/mcp"
            />
          </label>
          <label>
            请求头
            <TextArea
              aria-label="请求头"
              rows={2}
              value={headers}
              disabled={locked}
              onChange={(e) => setHeaders(e.target.value)}
              placeholder={'Authorization=Bearer ' + '$' + '{TOKEN}'}
            />
          </label>
        </>
      ) : (
        <>
          <label>
            启动命令
            <Input
              aria-label="启动命令"
              required
              value={command}
              disabled={locked}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="如 npx 或可执行文件路径"
            />
          </label>
          <label>
            命令参数
            <TextArea
              aria-label="命令参数"
              rows={2}
              value={args}
              disabled={locked}
              onChange={(e) => setArgs(e.target.value)}
              placeholder="每行一个参数，或填写 JSON 数组"
            />
          </label>
          <details className="library-advanced">
            <summary>环境变量与工作目录</summary>
            <label>
              环境变量
              <TextArea
                aria-label="环境变量"
                rows={2}
                value={env}
                disabled={locked}
                onChange={(e) => setEnv(e.target.value)}
                placeholder={'名称=' + '$' + '{ENV_NAME}'}
              />
            </label>
            <label>
              工作目录
              <Input
                aria-label="工作目录"
                value={cwd}
                disabled={locked}
                onChange={(e) => setCwd(e.target.value)}
                placeholder="默认使用项目目录"
              />
            </label>
          </details>
        </>
      )}
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      <div className="library-footer">
        <ActionButton className="primary-button" type="submit" isDisabled={locked}>
          {saving ? '正在保存…' : '保存服务'}
        </ActionButton>
      </div>
    </form>
  );
}

export function SyncForm({
  item,
  binding,
  initialDirection,
  busy,
  onDone,
}: {
  item: ManagedIntegration;
  binding?: NativeBinding;
  initialDirection?: SyncDirection;
} & FormProps) {
  const [cli, setCli] = useState<AgentId>(binding?.cli ?? 'codex'),
    [scope, setScope] = useState<IntegrationScope>(binding?.scope ?? item.scope);
  const [direction, setDirection] = useState<SyncDirection>(
    initialDirection ??
      (binding?.reported || binding?.status === 'native-changed' ? 'pull' : 'push'),
  );
  const [preview, setPreview] = useState<SyncPreview>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setPreview(undefined);
    setLoading(true);
    setError('');
    void window.workbench
      .invoke<SyncPreview>('integrations:preview', {
        id: item.id,
        cli,
        scope,
        direction,
        location: binding?.cli === cli && binding.scope === scope ? binding.location : undefined,
      })
      .then((p) => {
        if (current) setPreview(p);
      })
      .catch((e) => {
        if (current) setError(errorText(e));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [item.id, cli, scope, direction, binding, retry]);
  const linked = item.bindings.some((b) => !b.reported && b.cli === cli && b.scope === scope);
  async function apply() {
    if (!preview || saving) return;
    setSaving(true);
    try {
      const result = await window.workbench.invoke('integrations:apply', { token: preview.token });
      if (result !== null) await onDone();
    } catch (e) {
      setPreview(undefined);
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  }
  const locked = busy || saving;
  return (
    <div className="library-form">
      <div className="library-columns">
        <div className="library-field">
          <span>目标 CLI</span>
          <ChoiceSelect
            label="目标 CLI"
            options={cliOptions}
            value={cli}
            isDisabled={locked}
            onChange={(v) => {
              setCli(v as AgentId);
              setDirection('push');
              setPreview(undefined);
            }}
          />
        </div>
        <div className="library-field">
          <span>配置范围</span>
          <ChoiceSelect
            label="配置范围"
            options={scopeOptions}
            value={scope}
            isDisabled={locked}
            onChange={(v) => {
              setScope(v as IntegrationScope);
              setDirection('push');
              setPreview(undefined);
            }}
          />
        </div>
      </div>
      <div className="library-field">
        <span>同步方向</span>
        <ChoiceSelect
          label="同步方向"
          value={direction}
          isDisabled={locked}
          onChange={(v) => {
            setDirection(v as SyncDirection);
            setPreview(undefined);
          }}
          options={[
            { value: 'push', label: 'Athena → ' + integrationTargets[cli] },
            { value: 'pull', label: integrationTargets[cli] + ' → Athena' },
            {
              value: 'remove',
              label: '从此 CLI 移除',
              disabled:
                !linked ||
                Boolean(binding?.reported && binding.cli === cli && binding.scope === scope),
            },
          ]}
        />
      </div>
      {loading && <p role="status">正在比较配置…</p>}
      {preview && (
        <section className="library-diff" aria-label="同步预览">
          <strong>
            {preview.conflict
              ? '两边的内容不同'
              : preview.changes.length
                ? '将更改以下内容'
                : '内容一致'}
          </strong>
          <code>{preview.location}</code>
          {preview.conflict && (
            <p>
              {direction === 'pull'
                ? '继续将采用 CLI 版本。'
                : direction === 'remove'
                  ? '继续将移除 CLI 里的这一个条目。'
                  : '继续将采用 Athena 版本。'}
            </p>
          )}
          {preview.fields?.length ? (
            <dl className="library-values">
              {preview.fields.map((f) => (
                <div key={f.name}>
                  <dt>{f.name}</dt>
                  <dd>
                    <del>{f.before}</del>
                    <ins>{f.after}</ins>
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            preview.changes.length > 0 && (
              <ul>
                {preview.changes.map((k) => (
                  <li key={k}>{k}</li>
                ))}
              </ul>
            )
          )}
          {preview.notice && <p>{preview.notice}</p>}
        </section>
      )}
      {error && (
        <div role="alert" className="inline-error">
          {error} <ActionButton onPress={() => setRetry((n) => n + 1)}>重新比较</ActionButton>
        </div>
      )}
      <div className="library-footer">
        <ActionButton
          className="primary-button"
          isDisabled={locked || loading || !preview}
          onPress={() => void apply()}
        >
          {saving
            ? '正在更新…'
            : direction === 'remove'
              ? '确认移除'
              : direction === 'pull'
                ? '采用 CLI 版本'
                : preview?.conflict
                  ? '采用 Athena 版本'
                  : '确认同步'}
        </ActionButton>
      </div>
    </div>
  );
}

export function SkillEditor({ item, busy, onDone }: { item?: ManagedIntegration } & FormProps) {
  const [name, setName] = useState(''),
    [description, setDescription] = useState(''),
    [instructions, setInstructions] = useState('');
  const [scope, setScope] = useState<IntegrationScope>('project'),
    [loading, setLoading] = useState(Boolean(item)),
    [error, setError] = useState('');
  useEffect(() => {
    if (!item) return;
    let live = true;
    void window.workbench
      .invoke<string>('integrations:skill-entry', { id: item.id })
      .then((value) => {
        if (live) {
          setInstructions(value);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (live) setError(errorText(e));
      });
    return () => {
      live = false;
    };
  }, [item]);
  async function save() {
    if (loading || busy) return;
    setLoading(true);
    setError('');
    try {
      await window.workbench.invoke(
        'integrations:save-skill',
        item
          ? { id: item.id, revision: item.revision, content: instructions }
          : { name, scope, description, instructions },
      );
      await onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <form
      className="library-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {!item && (
        <>
          <label>
            名称
            <Input
              aria-label="Skill 名称"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="如 project-guide"
            />
          </label>
          <label>
            用途
            <Input
              aria-label="Skill 用途"
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <ChoiceSelect
            label="Skill 使用范围"
            options={scopeOptions}
            value={scope}
            onChange={(v) => setScope(v as IntegrationScope)}
          />
        </>
      )}
      <label>
        {item ? 'SKILL.md' : '执行指引'}
        <TextArea
          aria-label={item ? 'SKILL.md' : '执行指引'}
          rows={6}
          required
          disabled={loading}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
        />
      </label>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      <div className="library-footer">
        <ActionButton type="submit" className="primary-button" isDisabled={loading || busy}>
          保存 Skill
        </ActionButton>
      </div>
    </form>
  );
}

export function SkillFiles({ id }: { id: string }) {
  const [files, setFiles] = useState<string[]>([]),
    [next, setNext] = useState<number>(),
    [total, setTotal] = useState<number>();
  const [loading, setLoading] = useState(false),
    [error, setError] = useState('');
  async function load(offset: number) {
    if (loading) return;
    setLoading(true);
    setError('');
    try {
      const page = await window.workbench.invoke<{
        files: string[];
        total: number;
        nextOffset?: number;
      }>('integrations:skill-files', { id, offset });
      setFiles((previous) => (offset ? [...previous, ...page.files] : page.files));
      setTotal(page.total);
      setNext(page.nextOffset);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <details
      className="library-source skill-files"
      onToggle={(e) => {
        if (e.currentTarget.open && total === undefined) void load(0);
      }}
    >
      <summary>包内文件{total !== undefined ? '（' + total + '）' : ''}</summary>
      {files.length > 0 && (
        <ul>
          {files.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
        </ul>
      )}
      {loading && <small role="status">正在读取文件清单…</small>}
      {error && (
        <p role="alert">
          {error} <ActionButton onPress={() => void load(next ?? 0)}>重新读取</ActionButton>
        </p>
      )}
      {next !== undefined && (
        <ActionButton isDisabled={loading} onPress={() => void load(next)}>
          显示更多文件
        </ActionButton>
      )}
    </details>
  );
}
