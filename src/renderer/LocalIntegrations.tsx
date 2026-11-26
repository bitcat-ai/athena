import { useState } from 'react';
import { Input } from '@heroui/react';
import { BookOpen01Icon, RefreshCwIcon, Tick02Icon } from '@hugeicons-pro/core-stroke-rounded';
import { ActionButton, Icon } from './ui';
import type { ProviderSkill, ProviderSkillDiscovery, WorkspaceSkill } from '../shared/skills';
import { IntegrationManager } from './IntegrationManager';
import './local-integrations.css';

export function SkillsSettings({
  local,
  provider,
  discovery,
  selected,
  onUse,
  onRefresh,
  busy = false,
  conversationId,
}: {
  local: WorkspaceSkill[];
  provider: ProviderSkill[];
  discovery?: ProviderSkillDiscovery;
  selected: Set<string>;
  onUse: (name: string, source: 'local' | 'provider') => void;
  onRefresh: () => Promise<void>;
  busy?: boolean;
  conversationId?: string;
}) {
  const [query, setQuery] = useState('');
  const [manage, setManage] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const all = [
    ...provider.map((skill) => ({
      ...skill,
      key: `provider:${skill.name}`,
      available: skill.userInvocable,
      sourceName: skill.provider.name,
      location: skill.providerPath,
      issue: skill.userInvocable ? '' : '此 Skill 由 CLI 自动使用',
    })),
    ...local.map((skill) => ({
      ...skill,
      key: `local:${skill.name}`,
      source: 'local' as const,
      available: skill.availability === 'usable',
      sourceName:
        skill.source === 'athena'
          ? 'Athena'
          : skill.source === 'workspace'
            ? '当前项目'
            : '本机共享',
      location: skill.entryPath,
      issue: skill.diagnostics.map((x) => x.message).join('；'),
    })),
  ];
  const filtered = all.filter((skill) =>
    `${skill.name} ${skill.description} ${skill.sourceName}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  return (
    <div className="local-integrations">
      <div className="library-filters skill-view-filter" role="group" aria-label="Skills 视图">
        <ActionButton aria-pressed={!manage} onPress={() => setManage(false)}>
          用于任务
        </ActionButton>
        <ActionButton aria-pressed={manage} onPress={() => setManage(true)}>
          管理与同步
        </ActionButton>
      </div>
      {manage ? (
        <IntegrationManager
          kind="skill"
          busy={busy}
          onSkillsChanged={onRefresh}
          provider={provider}
          conversationId={conversationId}
        />
      ) : (
        <>
          <div className="settings-section-heading">
            <div>
              <h3>本机 Skills</h3>
              <p>选择 Skill 加入当前草稿，也可以在输入框使用 / 引用。</p>
            </div>
            <ActionButton
              aria-label="刷新 Skills"
              isDisabled={refreshing}
              onPress={() => {
                setRefreshing(true);
                void onRefresh().finally(() => setRefreshing(false));
              }}
            >
              <Icon icon={RefreshCwIcon} size={16} />
            </ActionButton>
          </div>
          <Input
            aria-label="搜索 Skills"
            placeholder="搜索名称、用途或来源"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {discovery && !['ready', 'empty'].includes(discovery.status) && (
            <p role="status" className="integration-notice">
              {discovery.provider.name} 的 Skill 暂不可用。可刷新重试，或使用本机共享 Skill。
            </p>
          )}
          <p className="integration-count">
            {filtered.length} 个 Skill · 已选择 {selected.size}/3
          </p>
          {!filtered.length && (
            <p className="integration-empty">
              {query
                ? '没有匹配的 Skill'
                : '还没有发现可用 Skill。安装到本机 CLI 或项目 .agents/skills 后刷新。'}
            </p>
          )}
          <ul className="integration-list" aria-label="Skills 列表">
            {filtered.map((skill) => (
              <li key={skill.key}>
                <Icon icon={BookOpen01Icon} size={18} />
                <div className="integration-copy">
                  <strong>{skill.name}</strong>
                  <span className="integration-source">{skill.sourceName}</span>
                  <p>{skill.description}</p>
                  <details>
                    <summary>来源与状态</summary>
                    <code>{skill.location ?? '由 CLI 提供'}</code>
                    <p>{skill.issue || '可用于任务'}</p>
                  </details>
                </div>
                <ActionButton
                  variant="secondary"
                  isDisabled={!skill.available || selected.has(skill.name) || selected.size >= 3}
                  onPress={() =>
                    onUse(skill.name, skill.source === 'provider' ? 'provider' : 'local')
                  }
                >
                  {selected.has(skill.name) ? (
                    <>
                      <Icon icon={Tick02Icon} size={14} />
                      已选择
                    </>
                  ) : (
                    '用于任务'
                  )}
                </ActionButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function McpSettings({ busy }: { busy: boolean }) {
  return <IntegrationManager kind="mcp" busy={busy} />;
}
