import { useCallback, useEffect, useRef, useState } from 'react';
import { Input, Modal } from '@heroui/react';
import {
  Add01Icon,
  AiBookIcon,
  ArrowRight01Icon,
  Link02Icon,
  RefreshCwIcon,
  Search01Icon,
  TerminalIcon,
} from '@hugeicons-pro/core-stroke-rounded';
import { ActionButton, Icon } from './ui';
import { AgentIcon } from './AgentIcon';
import { ChoiceSelect } from './ChoiceSelect';
import {
  BindingList,
  errorText,
  McpEditor,
  SkillEditor,
  SkillFiles,
  scopeOptions,
  SyncForm,
} from './IntegrationForms';
import {
  integrationTargets,
  type IntegrationInventory,
  type IntegrationKind,
  type IntegrationScope,
  type ManagedIntegration,
  type NativeBinding,
  type SyncDirection,
  type NativeIntegration,
} from '../shared/integration-library';
import type { LocalMcpServer, LocalMcpState } from '../shared/local-mcp';
import type {
  ProviderSkill,
  ProviderSkillDiscovery,
  WorkspaceSkill,
  SkillAccess,
} from '../shared/skills';
import { skillSources, skillServiceRows, type IntegrationRow } from './skill-service-rows';
import type { AgentId } from '../shared/types';
import './integration-manager.css';

type Sheet =
  | { page: 'add' | 'create' }
  | { page: 'import'; source?: NativeIntegration }
  | {
      page: 'detail' | 'edit' | 'sync' | 'delete';
      item: ManagedIntegration;
      binding?: NativeBinding;
      direction?: SyncDirection;
    };
const statusText = {
  discovered: '未连接',
  connecting: '正在连接',
  connected: '已连接',
  error: '连接异常',
};
function sourceAgent(source: string): AgentId | undefined {
  const n = source.split(' · ')[0];
  return (Object.keys(integrationTargets) as AgentId[]).find(
    (id) => integrationTargets[id] === n || id === n.toLowerCase(),
  );
}

export function IntegrationManager({
  kind,
  busy,
  onSkillsChanged,
  skillTasks,
  provider = [],
  conversationId,
}: {
  kind: IntegrationKind;
  busy: boolean;
  onSkillsChanged?: () => Promise<void>;
  provider?: ProviderSkill[];
  skillTasks?: {
    local: WorkspaceSkill[];
    selected: Set<string>;
    onUse: (name: string, source: 'local' | 'provider') => void;
    discovery?: ProviderSkillDiscovery;
  };
  conversationId?: string;
}) {
  const mcp = kind === 'mcp';
  const [library, setLibrary] = useState<IntegrationInventory>({
    items: [],
    sources: [],
    diagnostics: [],
  });
  const [gateway, setGateway] = useState<LocalMcpState>(),
    [loading, setLoading] = useState(true),
    [pending, setPending] = useState(false);
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('all'),
    [error, setError] = useState(''),
    [sheet, setSheet] = useState<Sheet>();
  const [scope, setScope] = useState<IntegrationScope>('project'),
    [sourceQuery, setSourceQuery] = useState(''),
    [sourceCli, setSourceCli] = useState('all');
  const [importName, setImportName] = useState('');
  const generation = useRef(0);
  const [rowLimit, setRowLimit] = useState(60);
  const reload = useCallback(
    async (refresh = false) => {
      const version = ++generation.current;
      setLoading(true);
      setError('');
      try {
        const [inv, connections] = await Promise.all([
          window.workbench.invoke<IntegrationInventory>('integrations:list', { kind }),
          mcp ? window.workbench.invoke<LocalMcpState>('local-mcp:list', { refresh }) : undefined,
        ]);
        if (generation.current !== version) return;
        setLibrary(inv);
        setGateway(connections);
        return inv;
      } catch (e) {
        if (generation.current === version) setError(errorText(e));
      } finally {
        if (generation.current === version) setLoading(false);
      }
    },
    [kind, mcp],
  );
  useEffect(() => {
    const off = window.workbench.onEvent((e) => {
      if (mcp && e.type === 'local-mcp:state') setGateway(e.state);
    });
    void reload();
    return () => {
      generation.current++;
      off();
    };
  }, [reload, mcp]);
  const close = () => {
    setSheet(undefined);
    setError('');
  };
  const open = (next: Sheet) => {
    setImportName(next.page === 'import' ? (next.source?.name ?? '') : '');
    setError('');
    setScope(next.page === 'import' ? (next.source?.scope ?? 'project') : 'project');
    setSourceQuery('');
    setSourceCli('all');
    setSheet(next);
  };
  const done = async () => {
    close();
    await reload();
    if (!mcp) await onSkillsChanged?.();
  };
  const locked = busy || pending;
  async function perform(fn: () => Promise<unknown>, finish: boolean) {
    if (locked) return;
    setPending(true);
    setError('');
    try {
      const result = await fn();
      if (finish && result && typeof result === 'object' && 'compare' in result && 'id' in result) {
        const inv = await reload();
        const item = inv?.items.find((i) => i.id === result.id);
        const source = result.compare as Pick<NativeBinding, 'cli' | 'scope' | 'location'>;
        const binding = item?.bindings.find(
          (b) => b.cli === source.cli && b.scope === source.scope && b.location === source.location,
        );
        if (!item || !binding) throw new Error('来源已变化，请刷新后重试');
        open({ page: 'sync', item, binding, direction: 'pull' });
        return;
      }
      if (finish && result !== null) await done();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(false);
    }
  }
  function connectionButton(server: LocalMcpServer) {
    const connect = (enabled: boolean) =>
      void perform(async () => {
        setGateway(
          await window.workbench.invoke<LocalMcpState>('local-mcp:connect', {
            id: server.id,
            enabled,
          }),
        );
      }, false);
    return (
      <>
        {server.enabled && (server.needsReview || server.status === 'error') && (
          <ActionButton variant="secondary" isDisabled={locked} onPress={() => connect(true)}>
            核对后重连
          </ActionButton>
        )}
        <ActionButton
          variant="secondary"
          isDisabled={locked || loading || server.status === 'connecting'}
          onPress={() => connect(!server.enabled)}
        >
          {server.status === 'connecting' ? '连接中…' : server.enabled ? '断开' : '连接'}
        </ActionButton>
      </>
    );
  }
  const selected =
    sheet && 'item' in sheet
      ? (library.items.find((i) => i.id === sheet.item.id) ?? sheet.item)
      : undefined;
  const nativeSkills = mcp ? library.sources : skillSources(library.sources, provider);
  const ids = new Set(library.items.map((i) => i.id));
  const rows: IntegrationRow[] = !mcp
    ? skillServiceRows(library.items, nativeSkills, skillTasks?.local ?? [], provider)
    : [
        ...library.items.map((item) => ({
          id: item.id,
          name: item.name,
          source: 'Athena',
          detail: item.description,
          item,
          server: gateway?.servers.find((s) => s.id === item.id),
        })),
        ...(gateway?.servers ?? [])
          .filter((s) => !ids.has(s.id))
          .map((server) => ({
            id: server.id,
            name: server.name,
            source: server.source,
            detail: server.transport === 'http' ? 'HTTP' : 'stdio',
            server,
          })),
      ];
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (filter === 'all' ||
        (filter === 'mine'
          ? Boolean(r.item)
          : mcp
            ? r.server?.enabled
            : r.item?.skillAccess === 'enabled')) &&
      (r.name + ' ' + r.source + ' ' + r.detail).toLowerCase().includes(needle),
  );
  function access(item: ManagedIntegration, value: SkillAccess) {
    return perform(async () => {
      await window.workbench.invoke('integrations:skill-access', {
        id: item.id,
        revision: item.revision,
        previous: item.skillAccess ?? 'manual',
        access: value,
      });
      await reload();
      await onSkillsChanged?.();
    }, false);
  }
  const sources = nativeSkills.filter(
    (s) =>
      (sourceCli === 'all' || s.cli === sourceCli) &&
      (s.name + ' ' + s.location).toLowerCase().includes(sourceQuery.toLowerCase()),
  );
  return (
    <div className="integration-manager">
      <header className="library-header">
        <div>
          <h3>{mcp ? 'MCP 服务' : 'Skill 服务'}</h3>
        </div>
        <div className="library-actions">
          <ActionButton
            aria-label={mcp ? '刷新 MCP 服务' : '刷新 Skills'}
            isIconOnly
            isDisabled={locked || loading}
            onPress={() =>
              void Promise.all([
                reload(true),
                ...(!mcp && onSkillsChanged ? [onSkillsChanged()] : []),
              ]).catch((e) => setError(errorText(e)))
            }
          >
            <Icon icon={RefreshCwIcon} size={16} />
          </ActionButton>
          <ActionButton
            variant="secondary"
            isDisabled={locked || loading}
            onPress={() => open({ page: 'import' })}
          >
            从 CLI 导入
          </ActionButton>
          <ActionButton
            className="primary-button"
            isDisabled={locked}
            onPress={() => open({ page: 'add' })}
          >
            <Icon icon={Add01Icon} size={16} />
            {mcp ? '添加服务' : '添加 Skill'}
          </ActionButton>
        </div>
      </header>
      <div className="library-controls">
        <div className="library-search">
          <Icon icon={Search01Icon} size={16} />
          <Input
            aria-label={mcp ? '搜索 MCP 服务' : '搜索 Skills'}
            placeholder="搜索名称或来源"
            value={query}
            onChange={(e) => {
              setRowLimit(60);
              setQuery(e.target.value);
            }}
          />
        </div>
        {
          <div
            className="library-filters"
            role="group"
            aria-label={mcp ? '筛选服务' : '筛选 Skill'}
          >
            {[
              ['all', '全部'],
              ['mine', '资料库'],
              ['enabled', '已启用'],
            ].map(([v, label]) => (
              <ActionButton
                key={v}
                aria-pressed={filter === v}
                onPress={() => {
                  setRowLimit(60);
                  setFilter(v);
                }}
              >
                {label}
              </ActionButton>
            ))}
          </div>
        }
      </div>
      <p className="library-count" role="status">
        {loading ? '正在读取配置…' : filtered.length + (mcp ? ' 个服务' : ' 个 Skill')}
      </p>
      {busy && <p className="integration-notice">当前任务结束后可以更改配置。</p>}
      {!mcp &&
        filter === 'all' &&
        skillTasks?.discovery &&
        !['ready', 'empty'].includes(skillTasks.discovery.status) && (
          <p role="status" className="integration-notice">
            {skillTasks.discovery.provider.name} 的原生 Skill 目录暂不可用。
          </p>
        )}
      {!sheet && error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      {!loading && !filtered.length && (
        <div className="library-empty">
          <Icon icon={mcp ? Link02Icon : AiBookIcon} size={25} />
          <strong>
            {query
              ? mcp
                ? '没有匹配的服务'
                : '没有匹配的 Skill'
              : filter === 'enabled'
                ? '暂无启用的服务'
                : mcp
                  ? '暂无 MCP 服务'
                  : '尚未添加 Skill'}
          </strong>
          <span>
            {query
              ? '试试其他名称或来源。'
              : filter === 'enabled'
                ? mcp
                  ? '从全部服务中选择要连接的工具。'
                  : '在资料库中启用需要的 Skill。'
                : '可以直接添加，也可以从已有 CLI 配置导入。'}
          </span>
        </div>
      )}
      <ul className="library-list" aria-label={mcp ? 'MCP 服务列表' : 'Skills 列表'}>
        {(mcp ? filtered : filtered.slice(0, rowLimit)).map((r) => {
          const agent = sourceAgent(r.source);
          const server = r.server;
          return (
            <li key={r.id}>
              <div className="library-mark">
                {agent ? (
                  <AgentIcon agent={agent} size={21} />
                ) : (
                  <Icon
                    icon={
                      mcp
                        ? server?.transport === 'stdio'
                          ? TerminalIcon
                          : Link02Icon
                        : AiBookIcon
                    }
                    size={20}
                  />
                )}
              </div>
              <div className="library-row-main">
                <strong>{r.name}</strong>
                {!mcp && (r.item || r.task) && r.detail && (
                  <p className="library-skill-description">{r.detail}</p>
                )}
                <div className="library-meta">
                  <span>{r.source}</span>
                  {(mcp || (!r.item && !r.task)) && <span>{r.detail}</span>}
                  {r.item && <span>{r.item.scope === 'project' ? '当前项目' : '本机用户'}</span>}
                  {!mcp && r.item && (
                    <span
                      className={
                        'library-state ' + (r.item.skillAccess === 'enabled' ? 'connected' : '')
                      }
                    >
                      <i />
                      {r.item.skillAccess === 'enabled'
                        ? '服务已启用'
                        : r.item.skillAccess === 'disabled'
                          ? '已停用'
                          : '仅手动选择'}
                    </span>
                  )}
                  {server && (
                    <span className={'library-state ' + server.status}>
                      <i />
                      {statusText[server.status]}
                      {server.toolCount !== undefined ? ' · ' + server.toolCount + ' 个工具' : ''}
                    </span>
                  )}
                </div>
                {!mcp && r.issue && <small>{r.issue}</small>}
                {!mcp && r.location && (
                  <details className="library-source">
                    <summary>来源位置</summary>
                    <code>{r.location}</code>
                  </details>
                )}
                {server?.message && <p className="inline-error">{server.message}</p>}
                {server?.enabled && server.status === 'discovered' && <small>下次使用时连接</small>}
                {!r.item && server && (
                  <details className="library-source">
                    <summary>连接来源</summary>
                    <code>{server.location}</code>
                  </details>
                )}
              </div>
              <div className="library-actions">
                {server && connectionButton(server)}
                {!mcp && r.task && (
                  <ActionButton
                    variant="secondary"
                    isDisabled={Boolean(
                      !r.task.available ||
                      skillTasks?.selected.has(r.task.name) ||
                      (skillTasks?.selected.size ?? 0) >= 3,
                    )}
                    onPress={() => skillTasks?.onUse(r.task!.name, r.task!.source)}
                  >
                    {skillTasks?.selected.has(r.task.name) ? '已选择' : '用于任务'}
                  </ActionButton>
                )}
                {!mcp && r.item && (
                  <ActionButton
                    variant="secondary"
                    isDisabled={
                      locked ||
                      loading ||
                      (r.item.userInvocableOnly && r.item.skillAccess !== 'enabled')
                    }
                    onPress={() =>
                      void access(
                        r.item!,
                        r.item!.skillAccess === 'enabled' ? 'disabled' : 'enabled',
                      )
                    }
                  >
                    {r.item.skillAccess === 'enabled' ? '停用服务' : '启用服务'}
                  </ActionButton>
                )}
                {!mcp && r.native && !r.item && !r.bound && !r.native.problem && (
                  <ActionButton
                    isDisabled={locked || loading}
                    onPress={() => open({ page: 'import', source: r.native })}
                  >
                    导入
                  </ActionButton>
                )}
                {r.bound && (
                  <ActionButton
                    isDisabled={locked || loading}
                    onPress={() =>
                      open({ page: 'sync', item: r.bound!.item, binding: r.bound!.binding })
                    }
                  >
                    查看差异
                  </ActionButton>
                )}
                {r.item && (
                  <ActionButton
                    aria-label={'管理 ' + r.name}
                    isDisabled={loading}
                    onPress={() => open({ page: 'detail', item: r.item! })}
                  >
                    管理
                    <Icon icon={ArrowRight01Icon} size={13} />
                  </ActionButton>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {!mcp && filtered.length > rowLimit && (
        <ActionButton variant="secondary" onPress={() => setRowLimit((n) => n + 60)}>
          显示更多 Skill（剩余 {filtered.length - rowLimit}）
        </ActionButton>
      )}
      {(library.diagnostics.length > 0 || Boolean(gateway?.diagnostics.length)) && (
        <details className="integration-notice">
          <summary>部分来源未能读取</summary>
          {[...new Set([...library.diagnostics, ...(gateway?.diagnostics ?? [])])].map((s) => (
            <p key={s}>{s}</p>
          ))}
        </details>
      )}
      {sheet && (
        <Modal.Backdrop
          isOpen
          onOpenChange={(isOpen) => {
            if (!isOpen && !pending) close();
          }}
        >
          <Modal.Container size="md">
            <Modal.Dialog className="integration-dialog">
              <Modal.CloseTrigger aria-label="关闭集成管理" />
              <Modal.Header>
                <Modal.Heading>
                  {sheet.page === 'add'
                    ? mcp
                      ? '添加 MCP 服务'
                      : '添加 Skill'
                    : sheet.page === 'import'
                      ? '从 CLI 导入'
                      : sheet.page === 'create'
                        ? '新建 Skill'
                        : sheet.page === 'edit'
                          ? mcp
                            ? '编辑服务'
                            : '编辑 Skill'
                          : sheet.page === 'sync'
                            ? '同步到原生 CLI'
                            : sheet.page === 'delete'
                              ? '从资料库移除'
                              : selected?.name}
                </Modal.Heading>
              </Modal.Header>
              <Modal.Body>
                {(sheet.page === 'add' || sheet.page === 'edit') && mcp && (
                  <McpEditor
                    key={selected?.id ?? 'new'}
                    item={selected}
                    busy={locked}
                    onDone={done}
                  />
                )}
                {!mcp && (sheet.page === 'edit' || sheet.page === 'create') && (
                  <SkillEditor item={selected} busy={locked} onDone={done} />
                )}
                {sheet.page === 'add' && !mcp && (
                  <div className="library-form">
                    <p>选择含有 SKILL.md 的文件夹。脚本、参考文件和资源会一并导入。</p>
                    <ChoiceSelect
                      label="Skill 使用范围"
                      options={scopeOptions}
                      value={scope}
                      onChange={(v) => setScope(v as IntegrationScope)}
                    />
                    <div className="library-footer">
                      <ActionButton
                        variant="secondary"
                        isDisabled={locked}
                        onPress={() => open({ page: 'create' })}
                      >
                        新建指引
                      </ActionButton>
                      <ActionButton
                        className="primary-button"
                        isDisabled={locked}
                        onPress={() =>
                          void perform(
                            () => window.workbench.invoke('integrations:add-skill', { scope }),
                            true,
                          )
                        }
                      >
                        选择 Skill 文件夹
                      </ActionButton>
                    </div>
                  </div>
                )}
                {sheet.page === 'detail' && selected && (
                  <div className="library-form">
                    <p>{selected.description}</p>
                    <div className="library-meta">
                      <span>来源 · {selected.origin}</span>
                      <span>{selected.scope === 'project' ? '当前项目' : '本机用户'}</span>
                    </div>
                    <div className="library-actions">
                      <ActionButton
                        className="primary-button"
                        isDisabled={locked}
                        onPress={() => open({ page: 'sync', item: selected })}
                      >
                        同步到 CLI
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        isDisabled={locked}
                        onPress={() => open({ page: 'edit', item: selected })}
                      >
                        {mcp ? '编辑定义' : '编辑入口'}
                      </ActionButton>
                      {!mcp && (
                        <ActionButton
                          isDisabled={locked}
                          onPress={() =>
                            void perform(
                              () =>
                                window.workbench.invoke('integrations:add-skill', {
                                  id: selected.id,
                                  revision: selected.revision,
                                  scope: selected.scope,
                                }),
                              true,
                            )
                          }
                        >
                          更新整个包
                        </ActionButton>
                      )}
                      <ActionButton
                        isDisabled={locked}
                        onPress={() => open({ page: 'delete', item: selected })}
                      >
                        移除
                      </ActionButton>
                    </div>
                    {selected.nativeRequirement && (
                      <p>原生配置依赖 · {selected.nativeRequirement}</p>
                    )}
                    {!mcp && (
                      <div className="library-field">
                        <span>在 Athena 中使用</span>
                        <ChoiceSelect
                          label="Skill 使用方式"
                          value={selected.skillAccess ?? 'manual'}
                          isDisabled={locked}
                          options={[
                            { value: 'manual', label: '仅手动选择' },
                            {
                              value: 'enabled',
                              label: '启用服务',
                              disabled: selected.userInvocableOnly,
                            },
                            { value: 'disabled', label: '停用' },
                          ]}
                          onChange={(v) => void access(selected, v as SkillAccess)}
                        />
                        <small>
                          {selected.userInvocableOnly
                            ? '该 Skill 声明只能由用户手动选择。'
                            : selected.skillAccess === 'enabled'
                              ? 'Agent 可按需读取入口和包内资源。'
                              : selected.skillAccess === 'disabled'
                                ? '已停用。原生 CLI 中已同步的包仍独立可用。'
                                : '选入任务后，Agent 可读取这个 Skill。'}
                        </small>
                      </div>
                    )}
                    {!mcp && <SkillFiles key={selected.id + selected.revision} id={selected.id} />}
                    <BindingList
                      item={selected}
                      disabled={locked}
                      open={(b) => open({ page: 'sync', item: selected, binding: b })}
                    />
                  </div>
                )}
                {sheet.page === 'sync' && (
                  <SyncForm
                    item={sheet.item}
                    binding={sheet.binding}
                    initialDirection={sheet.direction}
                    busy={locked}
                    onDone={done}
                  />
                )}
                {sheet.page === 'delete' && selected && (
                  <div className="library-form">
                    <p>移除资料库中的「{selected.name}」。已同步的原生 CLI 副本可以继续使用。</p>
                    <div className="library-footer">
                      <ActionButton
                        variant="secondary"
                        onPress={() => open({ page: 'detail', item: selected })}
                      >
                        返回
                      </ActionButton>
                      <ActionButton
                        className="primary-button"
                        isDisabled={locked}
                        onPress={() =>
                          void perform(
                            () =>
                              window.workbench.invoke('integrations:delete', {
                                id: selected.id,
                                revision: selected.revision,
                              }),
                            true,
                          )
                        }
                      >
                        确认移除
                      </ActionButton>
                    </div>
                  </div>
                )}
                {sheet.page === 'import' &&
                  (sheet.source ? (
                    <div className="library-form">
                      <strong>{sheet.source.name}</strong>
                      <code>{sheet.source.location}</code>
                      {mcp && (
                        <label>
                          资料库名称
                          <Input
                            value={importName}
                            onChange={(e) => setImportName(e.target.value)}
                          />
                        </label>
                      )}
                      <ChoiceSelect
                        label="导入到"
                        options={scopeOptions}
                        value={scope}
                        onChange={(v) => setScope(v as IntegrationScope)}
                      />
                      <div className="library-footer">
                        <ActionButton variant="secondary" onPress={() => open({ page: 'import' })}>
                          返回
                        </ActionButton>
                        <ActionButton
                          className="primary-button"
                          isDisabled={locked}
                          onPress={() =>
                            void perform(
                              () =>
                                sheet.source!.providerReported
                                  ? window.workbench.invoke('integrations:provider-import', {
                                      conversationId,
                                      cli: sheet.source!.cli,
                                      name: sheet.source!.name,
                                      location: sheet.source!.location,
                                      hash: sheet.source!.hash,
                                      scope,
                                    })
                                  : window.workbench.invoke('integrations:import', {
                                      kind,
                                      source: sheet.source!.id,
                                      scope,
                                      name: mcp ? importName : undefined,
                                    }),
                              true,
                            )
                          }
                        >
                          确认导入
                        </ActionButton>
                      </div>
                    </div>
                  ) : (
                    <div className="library-form">
                      <div className="library-columns">
                        <Input
                          aria-label="搜索原生条目"
                          placeholder="搜索条目名称"
                          value={sourceQuery}
                          onChange={(e) => setSourceQuery(e.target.value)}
                        />
                        <ChoiceSelect
                          label="来源 CLI"
                          value={sourceCli}
                          options={[
                            { label: '所有 CLI', value: 'all' },
                            ...Object.entries(integrationTargets).map(([value, label]) => ({
                              value,
                              label,
                            })),
                          ]}
                          onChange={setSourceCli}
                        />
                      </div>
                      <ul className="library-picker">
                        {sources.map((s) => (
                          <li key={s.id}>
                            <AgentIcon agent={s.cli} />
                            <div>
                              <strong>{s.name}</strong>
                              <small>
                                {integrationTargets[s.cli]} ·{' '}
                                {s.providerReported
                                  ? 'CLI 原生目录'
                                  : s.scope === 'project'
                                    ? '当前项目'
                                    : '本机用户'}
                              </small>
                              <code title={s.location}>{s.location}</code>
                              {s.problem && <small>{s.problem}</small>}
                              {s.requirement && <small>专属设置 · {s.requirement}</small>}
                            </div>
                            <ActionButton
                              variant="secondary"
                              isDisabled={locked || Boolean(s.problem)}
                              onPress={() => open({ page: 'import', source: s })}
                            >
                              导入
                            </ActionButton>
                          </li>
                        ))}
                      </ul>
                      {!sources.length && <p className="library-muted">未找到匹配的原生配置。</p>}
                    </div>
                  ))}
                {error && (
                  <p role="alert" className="inline-error">
                    {error}
                  </p>
                )}
              </Modal.Body>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      )}
    </div>
  );
}
