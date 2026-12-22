import type { ApprovalRequest, Settings } from './types';

export type CodexApprovalMode = 'follow' | 'confirm' | 'bypass' | 'legacy';
export interface CodexPermissions {
  mode: CodexApprovalMode;
  approval: 'never' | 'on-request' | 'untrusted' | 'granular' | 'unknown';
  sandbox: 'readOnly' | 'workspaceWrite' | 'dangerFullAccess' | 'externalSandbox' | 'unknown';
  reviewer: 'user' | 'auto_review' | 'guardian_subagent' | 'unknown';
}

// Existing explicit choices retain their prior semantics until the user selects a new mode.
export function codexApprovalMode(settings: Pick<Settings, 'codexApprovalMode' | 'unattended'>): CodexApprovalMode {
  const mode = settings.codexApprovalMode;
  if (mode === 'bypass' || mode === 'follow' || mode === 'confirm') return mode;
  if (mode !== undefined) return 'confirm';
  if (settings.unattended === true) return 'legacy';
  return settings.unattended === false ? 'confirm' : 'follow';
}

export function codexThreadOptions(mode: CodexApprovalMode, evidenceOnly = false) {
  if (!evidenceOnly && mode === 'follow') return {};
  if (!evidenceOnly && mode === 'bypass')
    return { sandbox: 'danger-full-access', approvalPolicy: 'never' };
  return {
    sandbox: 'read-only', approvalPolicy: evidenceOnly ? 'never' : 'untrusted', approvalsReviewer: 'user',
  };
}

/** Read only the effective policy, never config files, auth state or a previous thread's settings. */
export function codexPermissions(mode: CodexApprovalMode, response: Record<string, any>): CodexPermissions {
  const policy = response.approvalPolicy;
  const sandbox = (response.sandboxPolicy ?? response.sandbox)?.type;
  const reviewer = response.approvalsReviewer;
  return {
    mode,
    approval: ['never', 'on-request', 'untrusted'].includes(policy)
      ? policy : policy?.granular ? 'granular' : 'unknown',
    sandbox: ['readOnly', 'workspaceWrite', 'dangerFullAccess', 'externalSandbox'].includes(sandbox)
      ? sandbox : 'unknown',
    reviewer: ['user', 'auto_review', 'guardian_subagent'].includes(reviewer) ? reviewer : 'unknown',
  };
}

/** Page-only evaluation cannot call the script bridge's local file/transfer methods. */
export function codexHostScope(access?: CodexPermissions): 'ask' | 'page' | 'tools' {
  if (!access || access.mode === 'confirm') return 'ask';
  if (access.mode === 'legacy') return 'tools';
  if (access.approval === 'never' && access.sandbox === 'dangerFullAccess') return 'tools';
  if (access.mode !== 'follow') return 'ask';
  if (access.approval === 'never' && ['workspaceWrite', 'readOnly'].includes(access.sandbox))
    return 'page';
  if (access.approval === 'on-request' && access.sandbox === 'dangerFullAccess' && access.reviewer === 'user')
    return 'page';
  return 'ask';
}

export function skipHostApproval(
  scope: ReturnType<typeof codexHostScope>,
  request: Pick<ApprovalRequest, 'action' | 'pageOnly'>,
): boolean {
  if (request.action === 'browser-script' && request.pageOnly && scope === 'page') return true;
  return scope === 'tools' && (request.action === 'browser-script' || request.action === 'browser-upload' ||
    request.action === 'mcp-write' || request.action === 'repository-bind' || request.action === 'repository-push');
}
