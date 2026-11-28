import type { SkillAccess } from './skills';
import type { AgentId } from './types';

export const integrationTargets = {
  codex: 'Codex',
  claude: 'Claude Code',
  pi: 'Pi',
  opencode: 'OpenCode',
  kimi: 'Kimi',
  gemini: 'Gemini CLI',
  cursor: 'Cursor',
} satisfies Record<AgentId, string>;

export type IntegrationKind = 'mcp' | 'skill';
export type IntegrationScope = 'project' | 'user';
export type McpDefinition =
  | {
      transport: 'stdio';
      command: string;
      args: string[];
      env: Record<string, string>;
      cwd?: string;
    }
  | { transport: 'http'; url: string; headers: Record<string, string> };
export type SyncDirection = 'push' | 'pull' | 'remove';
export type SyncStatus =
  'synced' | 'local-changed' | 'native-changed' | 'conflict' | 'missing' | 'unreadable';
export interface NativeBinding {
  cli: AgentId;
  scope: IntegrationScope;
  location: string;
  status: SyncStatus;
  reason?: string;
  reported?: boolean;
}
export interface ManagedIntegration {
  id: string;
  name: string;
  kind: IntegrationKind;
  scope: IntegrationScope;
  revision: string;
  description: string;
  origin: string;
  skillAccess?: SkillAccess;
  userInvocableOnly?: boolean;
  nativeRequirement?: string;
  bindings: NativeBinding[];
}
export interface NativeIntegration {
  id: string;
  cli: AgentId;
  scope: IntegrationScope;
  kind: IntegrationKind;
  name: string;
  location: string;
  problem?: string;
  requirement?: string;
  providerReported?: boolean;
  hash?: string;
}
export interface IntegrationInventory {
  items: ManagedIntegration[];
  sources: NativeIntegration[];
  diagnostics: string[];
}
export interface SyncPreview {
  token: string;
  direction: SyncDirection;
  cli: AgentId;
  scope: IntegrationScope;
  location: string;
  conflict: boolean;
  changes: string[];
  fields?: { name: string; before: string; after: string }[];
  notice?: string;
}
