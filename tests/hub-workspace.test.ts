import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { HubWorkspaces } from '../src/main/hub-workspace';
import type { HubComponent, HubPack } from '../src/main/knowledge-hub';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A checkout with a remote beside it, and a "workspace" that is this machine's own shell. */
async function world(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'athena-hub-code-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote.git');
  const checkout = path.join(root, 'checkout');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(remote, 'config', 'receive.advertisePushOptions', 'true');
  // Stands in for the Git server: notes the push options, and answers a request for a merge
  // request the way GitLab does, with the address of the one it opened.
  await mkdir(path.join(remote, 'hooks'), { recursive: true });
  await writeFile(
    path.join(remote, 'hooks/post-receive'),
    `#!/bin/sh
i=0
while [ "$i" -lt "\${GIT_PUSH_OPTION_COUNT:-0}" ]; do
  eval "option=\\$GIT_PUSH_OPTION_$i"
  printf '%s\\n' "$option" >> asked
  [ "$option" = merge_request.create ] && opened=1
  i=$((i + 1))
done
[ -n "\${opened:-}" ] && printf '\\nView merge request for a branch:\\n  https://git.example.com/shop/console/-/merge_requests/7\\n'
exit 0
`,
    { mode: 0o755 },
  );
  git(root, 'init', '-q', '-b', 'main', checkout);
  git(checkout, 'config', 'user.name', 'Test');
  git(checkout, 'config', 'user.email', 'test@example.com');
  await writeFile(path.join(checkout, 'app.js'), 'export const a = 1;\n');
  await writeFile(path.join(checkout, 'local.properties'), 'host=prod\n');
  git(checkout, 'add', '-A');
  git(checkout, 'commit', '-q', '-m', 'base');
  git(checkout, 'remote', 'add', 'origin', remote);
  git(checkout, 'push', '-q', 'origin', 'main');
  // The workspace's own adaptation, never to be committed.
  await writeFile(path.join(checkout, 'local.properties'), 'host=sandbox\n');
  const seen: string[] = [];
  /** What the sandbox manager is told, per conversation. */
  const reported: string[] = [];
  const ensured: string[] = [];
  const pack = {
    id: 'shop',
    directory: root,
    sections: [],
    frequency: new Map(),
    manifest: {
      version: 1,
      name: '订单管理',
      match: [],
      components: {
        frontend: {
          repository: 'https://git.example.com/shop/console.git',
          workspace: 'shop-fe',
          directory: checkout,
          keepLocal: ['local.properties'],
          pushOptions: ['ci.skip'],
          apply: ['echo building', 'test -f app.js', 'echo restarted'],
        },
      },
    },
  } satisfies HubPack;
  const hub = new HubWorkspaces({
    shell: async (workspace, script) => {
      seen.push(workspace);
      return { command: '/bin/sh', args: ['-c', script], secrets: ['coder-token-value'] };
    },
    now: () => new Date('2026-01-02T03:04:05Z'),
    observe: (workspace, conversationId) => ({
      connection: (status) => reported.push(`${conversationId} ${workspace} ${status}`),
      started: (_id, command) => reported.push(`started ${command}`),
      output: (stream, text) => reported.push(`${stream} ${text.trim()}`),
      finished: (_id, _command, exitCode) => reported.push(`finished ${exitCode}`),
      files: (paths) => reported.push(`files ${paths.join(',')}`),
    }),
    ensure: async (workspace) => {
      ensured.push(workspace);
    },
  });
  // `null` stands for a page no pack owns; leaving it out means this pack.
  const call = async (
    name: string,
    args: Record<string, unknown>,
    of: HubPack | null = pack,
    conversationId?: string,
  ) => {
    const result = await hub.call(name, args, of ?? undefined, undefined, conversationId);
    let value: any;
    try {
      value = JSON.parse(result.text);
    } catch {
      value = result.text;
    }
    return { value, isError: result.isError === true };
  };
  return { remote, checkout, call, seen, pack, reported, ensured, hub };
}

test('a command runs in the component directory of the bound workspace', async (t) => {
  const w = await world(t);
  const listed = await w.call('workbench_code_exec', { component: 'frontend', command: 'pwd && ls' });
  assert.equal(listed.isError, false);
  assert.equal(listed.value.exit_code, 0);
  assert.match(listed.value.output, /checkout\napp\.js\nlocal\.properties/);
  assert.deepEqual(w.seen, ['shop-fe']);

  const failed = await w.call('workbench_code_exec', { component: 'frontend', command: 'echo no >&2; exit 3' });
  assert.equal(failed.isError, true);
  assert.equal(failed.value.exit_code, 3);
  assert.match(failed.value.output, /no/);

  // What a command prints goes to the model, so credentials are taken out of it.
  const printed = await w.call('workbench_code_exec', {
    component: 'frontend',
    command: 'echo http://bot:s3cr3t@git.example.com/x.git glpat-abcdefgh12345 coder-token-value',
  });
  assert.equal(printed.value.output.trim(), 'http://bot:***@git.example.com/x.git *** ***');

  const slow = await w.call('workbench_code_exec', { component: 'frontend', command: 'sleep 5', timeout_seconds: 1 });
  assert.match(slow.value.timed_out, /1 秒/);

  assert.equal((await w.call('workbench_code_exec', { component: 'backend', command: 'ls' })).isError, true);
  assert.equal((await w.call('workbench_code_exec', { component: 'frontend', command: 'ls' }, null)).isError, true);
});

test('before a plan is agreed the code is only read: a command that changes the checkout is reported', async (t) => {
  const w = await world(t);
  const look = async (command: string) => {
    const result = await w.hub.call('workbench_code_exec', { component: 'frontend', command }, w.pack, undefined, undefined, true);
    return { value: JSON.parse(result.text), isError: result.isError === true };
  };
  // Reading is as before, and the workspace's own adaptation (already changed) is no news.
  const read = await look('cat app.js && git status --short');
  assert.equal(read.isError, false);
  assert.match(read.value.output, /export const a = 1;\n M local\.properties/);
  assert.equal(read.value.violation, undefined);
  // A search that finds nothing fails as it always did, and is not a violation.
  const none = await look('grep -rn nothing-like-this app.js');
  assert.equal(none.value.exit_code, 1);
  assert.equal(none.value.violation, undefined);
  // A change to a tracked file, a new file, or a further change to an already changed file.
  for (const [command, file] of [
    ['echo "export const b = 2;" >> app.js', 'app.js'],
    ['echo x > fresh.js', 'fresh.js'],
    ['echo more >> local.properties', 'local.properties'],
  ]) {
    const changed = await look(command);
    assert.equal(changed.isError, true, command);
    assert.equal(changed.value.exit_code, 0);
    assert.match(changed.value.violation, /只能读代码/);
    assert.match(changed.value.changed_files, new RegExp(file.replace('.', '\\.')));
    assert.ok(!changed.value.output.includes('ATHENA-CHANGED'));
  }
  // Once a plan is in effect the same command is an ordinary one.
  const free = await w.call('workbench_code_exec', { component: 'frontend', command: 'echo y > later.js' });
  assert.equal(free.isError, false);
  assert.equal(free.value.violation, undefined);

  // The paths of a plan are checked against the checkout, in the order given.
  assert.deepEqual(await w.hub.exists(w.pack, 'frontend', ['app.js', 'src/missing.js', 'later.js', 'a b.js']), [
    true,
    false,
    true,
    false,
  ]);
  await assert.rejects(w.hub.exists(w.pack, 'backend', ['x']), /没有登记/);
});

test('a file is written inside the repository and nowhere else', async (t) => {
  const w = await world(t);
  const written = await w.call('workbench_code_write', {
    component: 'frontend',
    path: 'src/pages/list.js',
    content: "export const b = 'it''s';\n",
  });
  assert.equal(written.value.written, 'src/pages/list.js');
  assert.equal(written.value.bytes, 26);
  assert.match(written.value.next, /workbench_code_apply/);
  assert.equal(await readFile(path.join(w.checkout, 'src/pages/list.js'), 'utf8'), "export const b = 'it''s';\n");
  for (const bad of ['../outside.js', '/etc/passwd', '.git/config', 'a//b', 'a/./b', ''])
    assert.equal(
      (await w.call('workbench_code_write', { component: 'frontend', path: bad, content: 'x' })).isError,
      true,
      bad,
    );
});

test('applying runs the registered steps in order and stops at the first that fails', async (t) => {
  const w = await world(t);
  const applied = await w.call('workbench_code_apply', { component: 'frontend' });
  assert.equal(applied.value.applied, true);
  // The result itself says what comes next: check on the page, publish, then guide.
  assert.match(applied.value.next, /workbench_code_publish[\s\S]*workbench_browser_guide/);
  assert.deepEqual(applied.value.steps.map((step: { output: string }) => step.output.trim()), ['building', '', 'restarted']);
  git(w.checkout, 'rm', '-q', 'app.js');
  const failed = await w.call('workbench_code_apply', { component: 'frontend' });
  assert.equal(failed.isError, true);
  assert.equal(failed.value.failed_step, 2);
  assert.equal(failed.value.steps.length, 2);
});

test('publishing commits the change to an athena branch and leaves the base branch and local files alone', async (t) => {
  const w = await world(t);
  const nothing = await w.call('workbench_code_publish', { component: 'frontend', message: 'nothing yet' });
  assert.deepEqual(nothing.value, { published: false, reason: '这个组件里没有可提交的改动' });
  assert.equal(git(w.checkout, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');

  await w.call('workbench_code_write', { component: 'frontend', path: 'app.js', content: 'export const a = 2;\n' });
  await w.call('workbench_code_write', { component: 'frontend', path: 'src/download.js', content: 'export {};\n' });
  const base = git(w.remote, 'rev-parse', 'main');
  const first = await w.call('workbench_code_publish', {
    component: 'frontend',
    message: 'feat: add a download button',
    topic: 'Download Button!',
  });
  assert.equal(first.isError, false);
  assert.match(first.value.next, /workbench_browser_guide/);
  assert.match(first.value.branch, /^athena\/download-button-20260102-[0-9a-f]{4}$/);
  assert.equal(first.value.web, `https://git.example.com/shop/console/-/tree/${first.value.branch}`);
  assert.deepEqual(first.value.files.sort(), ['A\tsrc/download.js', 'M\tapp.js']);
  // On the remote: the branch holds the commit, and the base branch has not moved.
  assert.equal(git(w.remote, 'rev-parse', first.value.branch), first.value.commit);
  assert.equal(git(w.remote, 'rev-parse', 'main'), base);
  assert.equal(git(w.remote, 'log', '-1', '--format=%s', first.value.branch), 'feat: add a download button');
  // The workspace's own adaptation is still there and still uncommitted.
  assert.equal(git(w.checkout, 'status', '--porcelain'), 'M local.properties');

  // More work on the same task goes onto the same branch.
  await w.call('workbench_code_write', { component: 'frontend', path: 'src/download.js', content: 'export const c = 3;\n' });
  const second = await w.call('workbench_code_publish', { component: 'frontend', message: 'fix: wire it' });
  assert.equal(second.value.branch, first.value.branch);
  assert.equal(git(w.remote, 'rev-list', '--count', `main..${first.value.branch}`), '2');

  assert.equal((await w.call('workbench_code_publish', { component: 'frontend', message: '' })).isError, true);
});

test('publishing asks the Git server for a draft merge request and reports the one it opened', async (t) => {
  const w = await world(t);
  (w.pack.manifest.components.frontend as HubComponent).mergeRequest = { target: 'main', draft: true };
  await w.call('workbench_code_write', { component: 'frontend', path: 'app.js', content: 'export const a = 3;\n' });
  const done = await w.call('workbench_code_publish', {
    component: 'frontend',
    message: 'feat: export the list\n\nThe body is not part of the title.',
    topic: 'export',
  });
  assert.equal(done.isError, false);
  assert.equal(done.value.merge_request, 'https://git.example.com/shop/console/-/merge_requests/7');
  assert.equal(done.value.merge_request_opened, true);
  // Asked with the push itself: the manifest's options first, then the request, a title of one line.
  const asked = (await readFile(path.join(w.remote, 'asked'), 'utf8')).trim().split('\n');
  assert.deepEqual(asked.slice(0, 4), [
    'ci.skip',
    'merge_request.create',
    'merge_request.target=main',
    'merge_request.title=Draft: feat: export the list',
  ]);
  assert.match(asked[4], /^merge_request\.description=/);
  assert.equal(git(w.remote, 'log', '-1', '--format=%s', done.value.branch), 'feat: export the list');
});

test('what runs in the workspace is reported to the sandbox manager, for the conversation that asked', async (t) => {
  const w = await world(t);
  await w.call('workbench_code_exec', { component: 'frontend', command: 'echo one\necho two' }, w.pack, 'conversation-1');
  // The first use connects; the command shows by its first line, with its output and result.
  assert.deepEqual(w.reported, [
    'conversation-1 shop-fe connecting',
    'conversation-1 shop-fe ready',
    'started echo one …',
    'stdout one\ntwo',
    'finished 0',
  ]);
  w.reported.length = 0;
  await w.call('workbench_code_write', { component: 'frontend', path: 'src/a.js', content: 'x' }, w.pack, 'conversation-1');
  await w.call('workbench_code_apply', { component: 'frontend' }, w.pack, 'conversation-1');
  assert.deepEqual(w.reported, [
    'files src/a.js',
    'started 让改动生效（1/3）',
    'stdout building',
    'finished 0',
    'started 让改动生效（2/3）',
    'finished 0',
    'started 让改动生效（3/3）',
    'stdout restarted',
    'finished 0',
  ]);
  // Every use first makes sure the workspace is running.
  assert.deepEqual(w.ensured, ['shop-fe', 'shop-fe', 'shop-fe', 'shop-fe', 'shop-fe']);
  // A call that belongs to no conversation is carried out and reported to nobody.
  w.reported.length = 0;
  assert.equal((await w.call('workbench_code_exec', { component: 'frontend', command: 'true' })).isError, false);
  assert.deepEqual(w.reported, []);
});
