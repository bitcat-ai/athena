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
  return (
    <IntegrationManager
      kind="skill"
      busy={busy}
      conversationId={conversationId}
      provider={provider}
      onSkillsChanged={onRefresh}
      skillTasks={{ local, selected, onUse, discovery }}
    />
  );
}
export function McpSettings({ busy }: { busy: boolean }) {
  return <IntegrationManager kind="mcp" busy={busy} />;
}
