import assert from 'node:assert/strict';
import test from 'node:test';
import {
  codexApprovalMode, codexHostScope, codexPermissions, codexThreadOptions, skipHostApproval,
} from '../src/shared/codex-approval';

test('follow is the default and explicit choices supersede the old unattended setting', () => {
  assert.equal(codexApprovalMode({}), 'follow');
  assert.equal(codexApprovalMode({ unattended: false }), 'confirm');
  assert.equal(codexApprovalMode({ unattended: true }), 'legacy');
  assert.equal(codexApprovalMode({ unattended: true, codexApprovalMode: 'follow' }), 'follow');
  assert.equal(codexApprovalMode({ codexApprovalMode: 'legacy' as never }), 'confirm');
  assert.deepEqual(codexThreadOptions('follow'), {});
  assert.deepEqual(codexThreadOptions('bypass'), { sandbox: 'danger-full-access', approvalPolicy: 'never' });
  assert.deepEqual(codexThreadOptions('bypass', true), {
    sandbox: 'read-only', approvalPolicy: 'never', approvalsReviewer: 'user',
  });
});

test('only current-page evaluation can skip a prompt with page scope', () => {
  const policy = { approvalPolicy: 'on-request', sandbox: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
  assert.equal(codexHostScope(codexPermissions('follow', policy)), 'page');
  assert.equal(codexHostScope(codexPermissions('follow', { ...policy, approvalsReviewer: 'auto_review' })), 'ask');
  assert.equal(codexHostScope(codexPermissions('follow', { ...policy, sandboxPolicy: { type: 'workspaceWrite' } })), 'ask');
  assert.equal(codexHostScope(codexPermissions('follow', { ...policy, approvalPolicy: { granular: {} } })), 'ask');
  assert.equal(codexHostScope(codexPermissions('follow', {})), 'ask');
  assert.equal(codexHostScope(codexPermissions('bypass', policy)), 'ask');
  assert.ok(skipHostApproval('page', { action: 'browser-script', pageOnly: true }));
  assert.ok(!skipHostApproval('ask', { action: 'browser-script', pageOnly: true }));
  for (const action of ['browser-script', 'browser-upload', 'mcp-write', 'repository-bind', 'repository-push'] as const) {
    assert.ok(!skipHostApproval('page', { action }));
    assert.ok(skipHostApproval('tools', { action }));
  }
  for (const action of ['browser-help', 'browser-guide', undefined] as const)
    assert.ok(!skipHostApproval('tools', { action }));
});

test('never does not expand a constrained sandbox into full host access', () => {
  const policy = { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
  for (const mode of ['follow', 'bypass'] as const)
    assert.equal(codexHostScope(codexPermissions(mode, policy)), 'tools');
  assert.equal(codexHostScope(codexPermissions('confirm', policy)), 'ask');
  for (const type of ['readOnly', 'workspaceWrite', 'externalSandbox', 'invalid']) {
    const response = { ...policy, sandboxPolicy: { type } };
    assert.equal(codexHostScope(codexPermissions('bypass', response)), 'ask');
    assert.equal(codexHostScope(codexPermissions('follow', response)),
      type === 'readOnly' || type === 'workspaceWrite' ? 'page' : 'ask');
  }
});
