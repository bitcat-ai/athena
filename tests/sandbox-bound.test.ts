import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { SandboxPool, type SandboxBackend } from '../src/main/sandbox-pool';
import type { LocalSandboxView } from '../src/shared/sandbox';

const DAY = 24 * 60 * 60_000;
const signal = new AbortController().signal;

test('a workspace the business keeps running is listed and shown while in use, and is never recycled, stopped or removed', async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'athena-bound-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const released: string[] = [];
  const views: LocalSandboxView[] = [];
  const states = new Map([
    ['shop-fe', 'running'],
    ['shop-server', 'stopped'],
  ]);
  let now = 1000 * DAY;
  const fake = (prefix: string): SandboxBackend => ({
    prefix,
    containerName: (id) => prefix + id,
    open: async () => prefix,
    containers: async () => new Map(),
    workspaces: async () => [],
    release: async (name, remove) => {
      released.push(`${remove ? 'remove' : 'stop'} ${name}`);
    },
    call: async () => ({ text: '{}' }),
    cancelTurn: async () => {},
    dispose: async () => {},
  });
  const pool = new SandboxPool(directory, '/nowhere/athena-sandbox.mjs', () => {}, (view) => views.push(view), {
    backend: (target) => fake(`athena-${target}-`),
    coder: {
      backend: () => fake('athena-coder-'),
      connection: () => ({ connected: true, origin: 'https://coder.example', username: 'tester', insecure: false }),
      templates: async () => [],
      states: async (names) =>
        new Map(names.filter((name) => states.has(name)).map((name) => [name, states.get(name)!])),
    },
    now: () => now,
  });
  t.after(() => pool.dispose());
  pool.bind([
    { name: '订单管理 · 前端', workspace: 'shop-fe', runtime: 'frontend' },
    { name: '订单管理 · 后端', workspace: 'shop-server', runtime: 'backend' },
  ]);
  await pool.load();
  await pool.reconcile();

  // On the list like any sandbox, marked as the business's own, with the state Coder reports.
  const listed = (await pool.instances(true)).instances;
  assert.deepEqual(
    listed.map((item) => [item.id, item.name, item.provider, item.external, item.status, item.keep]),
    [
      ['bound:shop-fe', '订单管理 · 前端', 'coder', true, 'running', true],
      ['bound:shop-server', '订单管理 · 后端', 'coder', true, 'stopped', true],
    ],
  );
  // Not used since Athena started: no time of a last use is claimed.
  assert.deepEqual(listed.map((item) => item.lastUsedAt), [0, 0]);
  assert.equal(pool.boundRunning('shop-fe'), true);
  assert.equal(pool.boundRunning('shop-server'), false);
  assert.deepEqual(pool.describe('bound:shop-fe'), { name: '订单管理 · 前端', runtime: 'frontend', provider: 'coder' });

  // What is run there shows as that conversation's sandbox, with the command and its output.
  const work = pool.activity('shop-server', 'conversation-1')!;
  work.connection('connecting');
  assert.equal((await pool.instances()).instances[1].status, 'starting');
  work.connection('ready');
  work.started('c1', 'git status --short');
  work.output('stdout', ' M app.js\n');
  work.finished('c1', 'git status --short', 0);
  work.files(['src/download.js']);
  const view = views.at(-1)!;
  assert.equal(view.instance, 'bound:shop-server');
  assert.equal(view.conversationId, 'conversation-1');
  assert.equal(view.connection, 'ready');
  assert.equal(view.name, 'shop-server');
  assert.deepEqual(
    view.lines.map((line) => `${line.kind}: ${line.text}`),
    ['command: $ git status --short', 'stdout:  M app.js', 'status: 退出码 0', 'status: 已写入 1 个文件：src/download.js'],
  );
  assert.deepEqual(pool.state('conversation-1').map((item) => item.instance), ['bound:shop-server']);
  // Reaching it is news of its state too.
  assert.equal((await pool.instances()).instances[1].status, 'running');
  assert.equal((await pool.instances()).instances[1].lastUsedAt, now);
  assert.equal(pool.activity('somebody-elses', 'conversation-1'), undefined);

  // Its lifetime is not Athena's: no button, rule or tool stops or removes it.
  for (const act of [() => pool.stop('bound:shop-fe'), () => pool.remove('bound:shop-fe'), () => pool.start('bound:shop-fe'), () => pool.keep('bound:shop-fe', false)])
    await assert.rejects(act, /业务自己的沙箱/);
  now += 60 * DAY;
  await pool.sweep();
  assert.deepEqual(released, []);
  assert.equal((await pool.instances()).instances.length, 2);
  await assert.rejects(
    pool.call('athena_sandbox_exec', { sandbox: '订单管理 · 前端', command: 'ls' }, { conversationId: 'conversation-1', turnId: 'turn', signal }),
    /沙箱/,
  );
  // It is not written to the saved list either: the knowledge pack says what is bound.
  const saved = await readFile(path.join(directory, 'instances.json'), 'utf8').catch(() => '{"instances":[]}');
  assert.ok(!saved.includes('shop-fe'));

  pool.bind([]);
  assert.deepEqual((await pool.instances()).instances, []);
  assert.deepEqual(released, []);
});
