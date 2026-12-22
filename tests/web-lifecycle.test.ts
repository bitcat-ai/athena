/** Real pinned daemon and owned Chrome; no model requests or personal browser data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, rm } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { AgentBrowserWorker } from '../src/main/agent-browser-server';
import { liveWeb, refOf, until, webFixture } from './web-fixture';

const options = { skip: !liveWeb, timeout: 60000 };
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const never = (page: number) => ({
  page,
  for: 'text',
  value: 'never-published-marker',
  timeout: 30000,
});

test(
  'task detail retains action arguments and page identity without persisting input values',
  options,
  async () => {
    const f = await webFixture('/plain');
    try {
      const task = await f.begin('audit-detail');
      const snapshot = await f.call('web_snapshot', { page: task.page });
      const ref = refOf(snapshot.text, 'Title');
      await f.call('web_act', {
        page: task.page,
        kind: 'fill',
        ref,
        value: 'never-store-this-input',
        credentials: 'never-store-extra-credentials',
      });
      let audit = await f.runtime.server.detail(task.sessionId);
      const action = audit.dispatches.find((x) => x.toolName === 'act')!;
      assert(action.argsJson, 'action arguments must be present');
      assert.deepEqual(JSON.parse(action.argsJson), {
        page: task.page,
        kind: 'fill',
        ref,
        value: '[hidden]',
      });
      assert.equal(action.targetId, f.browser.getState().activeTabId);
      assert.equal(action.title, 'Tasks');
      assert.equal(audit.session.site, new URL(f.origin).host);
      await f.call('web_act', {
        page: task.page,
        kind: 'fill',
        fields: [{ ref, value: 'never-store-batch-input' }],
      });
      await f.call('web_navigate', {
        page: task.page,
        url: f.origin + '/next?token=never-store-url-token#never-store-fragment',
      });
      const invalid = await f.runtime.callTool('web_act', {
        page: task.page,
        kind: 'click',
        ref: 'never-log-invalid-ref',
      });
      assert(invalid.isError);
      audit = await f.runtime.server.detail(task.sessionId);
      const failure = audit.dispatches.filter((x) => x.toolName === 'act').at(-1)!;
      assert.equal(JSON.parse(failure.resultMeta!).isError, true);
      assert(JSON.parse(failure.resultMeta!).error);
      assert.equal(failure.targetId, action.targetId);
      assert.equal(failure.title, 'Tasks');
      const serialized = JSON.stringify(audit);
      for (const secret of [
        'never-store-this-input',
        'never-store-extra-credentials',
        'never-log-invalid-ref',
        'never-store-batch-input',
        'never-store-url-token',
        'never-store-fragment',
      ])
        assert(!serialized.includes(secret), secret);
      await f.runtime.finishTask('audit-detail', false);
      assert.equal((await f.runtime.server.detail(task.sessionId)).session.status, 'failed');
    } finally {
      await f.cleanup();
    }
  },
);

test('ending a recording does not wait for or cancel a read-only wait', options, async () => {
  const f = await webFixture('/plain');
  try {
    f.browser.startRecording();
    const task = await f.begin('recording-with-read');
    let completed = false;
    const pending = f.runtime.callTool('web_wait', never(task.page)).then((result) => {
      completed = true;
      return result;
    });
    await until(() => task.worker.sockets.size, 'the wait to reach the daemon');
    const started = performance.now();
    const recording = await f.browser.stopRecording();
    assert(recording.endedAt);
    assert(performance.now() - started < 1000);
    assert.equal(completed, false, 'ending capture should not cancel the task');
    await f.runtime.cancelTask();
    assert((await pending).isError);
    await f.runtime.finishTask('recording-with-read');
  } finally {
    await f.cleanup();
  }
});

test(
  'clean completion reuses its daemon while task records, refs and authority stay separate',
  options,
  async (t) => {
    const f = await webFixture('/plain');
    try {
      const first = await f.begin('first');
      const firstTab = f.browser.getState().activeTabId!;
      const pid = first.worker.daemon.pid;
      assert(pid);
      await f.call('web_snapshot', { page: first.page });
      await f.runtime.finishTask('first');
      const firstRecord = await f.runtime.server.detail(first.sessionId);
      assert.equal(firstRecord.session.status, 'done');
      assert(alive(pid));
      assert.equal(first.worker.sockets.size, 0, 'completed requests leave no open socket');
      await f.browser.newTab(f.origin + '/second');
      const second = await f.begin('second');
      assert.equal(second.worker.daemon.pid, pid, 'a completed task hands on its healthy daemon');
      assert(second.elapsed < 500, `reused task setup took ${second.elapsed} ms`);
      assert.notEqual(second.sessionId, first.sessionId);
      await first.client.cancel();
      await first.client.close(false);
      await assert.rejects(
        () => first.client.call('act', { page: first.page, kind: 'press', key: 'Enter' }),
        /已停止/,
      );
      assert(alive(pid), 'a finished task cannot stop the daemon it handed on');
      const snap = await f.call('web_snapshot', { page: second.page });
      await f.call('web_act', {
        page: second.page,
        kind: 'fill',
        ref: refOf(snap.text, 'Title'),
        value: '第二轮',
      });
      assert.equal(await f.state(`document.querySelector('#title').value`), '第二轮');
      const original = await f.browser.nativeEvaluate(
        firstTab,
        `document.querySelector('#title').value`,
        5000,
      );
      assert.equal(original.value, '');
      await f.runtime.finishTask('second');
      assert.deepEqual(await f.runtime.server.detail(first.sessionId), firstRecord);
      const readonly = await f.begin('readonly', true);
      assert.equal(readonly.worker.daemon.pid, pid);
      const refused = await f.runtime.callTool('web_act', {
        page: readonly.page,
        kind: 'press',
        key: 'Enter',
      });
      assert(refused.isError);
      assert.match(refused.text, /只允许读取/);
      assert((await f.runtime.callTool('web_tabs', { action: 'new' })).isError);
      await f.call('web_tabs', { action: 'list' });
      await f.call('web_read', { page: readonly.page, format: 'text' });
      await f.runtime.finishTask('readonly');
      assert.equal((await f.runtime.server.records()).length, 3);
      const directory = first.worker.directory;
      await access(directory);
      await f.runtime.stop();
      assert(!alive(pid));
      await assert.rejects(access(directory), /ENOENT/);
      t.diagnostic(
        `first setup ${first.elapsed}ms; reused setup ${second.elapsed}ms; same daemon PID ${pid}`,
      );
    } finally {
      await f.cleanup();
    }
  },
);

test(
  'stopping ends in-flight and queued work, old refs die, and a takeover resumes on a fresh daemon',
  options,
  async (t) => {
    const f = await webFixture('/plain');
    const title = () => f.state(`document.querySelector('#title').value`);
    try {
      const primed = await f.begin('prime');
      const staleRef = refOf((await f.call('web_snapshot', { page: primed.page })).text, 'Title');
      const initialPid = primed.worker.daemon.pid;
      await f.runtime.finishTask('prime');
      const cancel = await f.begin('cancel');
      assert.equal(cancel.worker.daemon.pid, initialPid);
      const snap = await f.call('web_snapshot', { page: cancel.page });
      const pending = f.runtime.callTool('web_wait', never(cancel.page));
      await until(() => cancel.worker.sockets.size, 'the wait to reach the daemon');
      const queued = f.runtime.callTool('web_act', {
        page: cancel.page,
        kind: 'fill',
        ref: refOf(snap.text, 'Title'),
        value: 'must not execute',
      });
      const started = performance.now();
      await f.runtime.cancelTask();
      assert((await pending).isError);
      assert((await queued).isError);
      assert(!alive(initialPid));
      assert.equal(await title(), '');
      await f.runtime.finishTask('cancel');
      const cancelMs = Math.round(performance.now() - started);
      assert.equal((await f.runtime.server.detail(cancel.sessionId)).session.status, 'cancelled');
      const restarted = await f.begin('after-stop');
      const replacementPid = restarted.worker.daemon.pid;
      assert.notEqual(replacementPid, initialPid);
      await f.runtime.finishTask('after-stop');
      const takeover = await f.begin('takeover');
      assert.equal(takeover.worker.daemon.pid, replacementPid);
      const selected = (await f.browser.queryElements({ selector: '#title' })).elements[0];
      const observing = f.runtime.callTool('web_wait', never(takeover.page));
      await until(() => takeover.worker.sockets.size, 'the wait to reach the daemon');
      const takeoverStart = performance.now();
      await f.browser.selectElement(selected.ref);
      assert((await observing).isError);
      assert(!alive(replacementPid));
      const takeoverMs = Math.round(performance.now() - takeoverStart);
      const blocked = await f.runtime.callTool('web_act', {
        page: takeover.page,
        kind: 'press',
        key: 'Enter',
      });
      assert.match(blocked.text, /重新观察/);
      const resumeStart = performance.now();
      const fresh = await f.call('web_snapshot', { page: takeover.page });
      const resumeMs = Math.round(performance.now() - resumeStart);
      const resumedClient = (f.runtime as any).current.client;
      const resumedPid = resumedClient.worker.daemon.pid;
      assert.notEqual(resumedPid, replacementPid);
      assert.notEqual(resumedClient.id, takeover.sessionId);
      const stale = await f.runtime.callTool('web_act', {
        page: takeover.page,
        kind: 'fill',
        ref: staleRef,
        value: 'stale write',
      });
      assert(stale.isError);
      assert.match(stale.text, /引用已失效/);
      const barred = await f.runtime.callTool('web_act', {
        page: takeover.page,
        kind: 'fill',
        ref: refOf(fresh.text, 'Title'),
        value: 'blocked write',
      });
      assert(barred.isError);
      assert.equal(await title(), '');
      await f.recover(takeover.page, 'Nothing saved');
      await f.runtime.finishTask('takeover');
      assert(!alive(resumedPid), 'a session with errors must not hand on its daemon');
      assert.equal((await f.runtime.server.detail(resumedClient.id)).session.status, 'failed');
      const failed = await f.begin('model-failed');
      const failedPid = failed.worker.daemon.pid;
      await f.runtime.finishTask('model-failed', false);
      assert(!alive(failedPid));
      assert(cancelMs < 1000, `cancellation took ${cancelMs} ms`);
      assert(takeoverMs < 1000, `takeover took ${takeoverMs} ms`);
      assert(resumeMs < 1500, `the first step on a fresh daemon took ${resumeMs} ms`);
      t.diagnostic(`cancellation ${cancelMs}ms; takeover ${takeoverMs}ms; resume ${resumeMs}ms`);
    } finally {
      await f.cleanup();
    }
  },
);

test('a task joining prewarm waits for the Chrome attachment before its first action', options, async (t) => {
  const f = await webFixture('/plain');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  try {
    await f.runtime.stop();
    const original = AgentBrowserWorker.prototype.command;
    let attaching = false;
    t.mock.method(AgentBrowserWorker.prototype, 'command', async function (
      this: AgentBrowserWorker, command: Record<string, unknown>, timeout?: number,
    ) {
      if (command.action === 'launch') {
        attaching = true;
        await gate;
      }
      return original.call(this, command, timeout);
    });
    await f.runtime.start();
    await until(() => attaching, 'the daemon to start attaching');
    let ready = false;
    const acquired = f.runtime.server.acquireWorker().then((worker) => {
      ready = true;
      return worker;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ready, false, 'a running process alone is not a usable browser');
    release();
    const { page, worker } = await f.begin('after-prewarm');
    assert.equal(worker, await acquired);
    refOf((await f.call('web_snapshot', { page })).text, 'Title');
  } finally {
    release();
    await f.cleanup();
  }
});

test(
  'shutdown during startup leaves no daemon behind, and a browser restart rebinds',
  options,
  async () => {
    const f = await webFixture('/plain');
    const server = f.runtime.server as any;
    try {
      await f.runtime.stop();
      // The daemon for the first task is prepared in the background as soon as the executor is ready.
      await f.runtime.start();
      await until(() => server.worker, 'the background daemon to be created');
      const early = server.worker;
      await f.runtime.stop();
      assert(!early.alive);
      if (early.daemon?.pid) assert(!alive(early.daemon.pid));
      if (early.directory) await assert.rejects(access(early.directory), /ENOENT/);
      assert.equal(server.worker, undefined);

      await f.runtime.start();
      f.browser.allowAgentControl();
      const opening = f.runtime.beginTask('opening').then(
        () => undefined,
        (error) => error,
      );
      await f.runtime.stop();
      assert((await opening) instanceof Error, 'a task cannot begin on a stopped executor');
      assert.equal(server.sessions.size, 0);
      assert.equal(server.worker, undefined);
      assert.equal(f.runtime.getState().status, 'stopped');
      assert((await f.runtime.callTool('web_snapshot', { page: 1 })).isError);

      await f.runtime.start();
      const fresh = await f.begin('after-shutdown');
      const attachedPid = fresh.worker.daemon.pid;
      await f.call('web_snapshot', { page: fresh.page });
      await f.runtime.finishTask('after-shutdown');
      assert(alive(attachedPid));
      await f.browser.dispose();
      await f.browser.start(f.origin + '/restarted');
      await f.runtime.start();
      assert(!alive(attachedPid), 'a daemon bound to the old browser is not kept');
      const rebound = await f.begin('after-browser-restart');
      assert.notEqual(rebound.worker.daemon.pid, attachedPid);
      const snapshot = await f.call('web_snapshot', { page: rebound.page });
      await f.call('web_act', {
        page: rebound.page,
        kind: 'fill',
        ref: refOf(snapshot.text, 'Title'),
        value: 'after restart',
      });
      assert.equal(await f.state(`document.querySelector('#title').value`), 'after restart');
      await f.runtime.finishTask('after-browser-restart');
    } finally {
      await f.cleanup();
    }
  },
);

test('a daemon that dies between steps is replaced and its refs are refused', options, async () => {
  const f = await webFixture('/plain');
  try {
    const task = await f.begin('crash');
    const snapshot = await f.call('web_snapshot', { page: task.page });
    const pid = task.worker.daemon.pid;
    process.kill(pid, 'SIGKILL');
    await until(() => !task.worker.alive, 'the daemon to exit');
    const stale = await f.runtime.callTool('web_act', {
      page: task.page,
      kind: 'fill',
      ref: refOf(snapshot.text, 'Title'),
      value: 'lost',
    });
    assert(stale.isError);
    assert.match(stale.text, /引用已失效/);
    assert.equal(await f.state(`document.querySelector('#title').value`), '');
    await f.recover(task.page, 'Nothing saved');
    const again = await f.call('web_snapshot', { page: task.page });
    assert.notEqual(task.client.worker.daemon.pid, pid);
    await f.call('web_act', {
      page: task.page,
      kind: 'fill',
      ref: refOf(again.text, 'Title'),
      value: 'recovered',
    });
    assert.equal(await f.state(`document.querySelector('#title').value`), 'recovered');
    assert.equal(f.runtime.getState().status, 'ready');
    await f.runtime.finishTask('crash');
  } finally {
    await f.cleanup();
  }
});

test('a daemon does not outlive a host that is killed', options, async () => {
  const host = spawn(process.execPath, ['--import', 'tsx', 'tests/web-host.ts'], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let info: { daemon: number; directory: string; browser?: number; temp: string } | undefined;
  try {
    let output = '';
    host.stdout.on('data', (chunk) => (output += chunk));
    await until(() => output.includes('\n') || host.exitCode !== null, 'the host to start', 30000);
    info = JSON.parse(output);
    assert(alive(info!.daemon));
    await access(info!.directory);
    host.kill('SIGKILL');
    await once(host, 'exit');
    await until(() => !alive(info!.daemon), 'the daemon to stop with its host');
    await until(
      () =>
        access(info!.directory).then(
          () => false,
          () => true,
        ),
      'its private directory to be removed',
    );
  } finally {
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
    // The killed host could not close its own browser.
    for (const pid of [info?.daemon, info?.browser])
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    for (const directory of [info?.directory, info?.temp])
      if (directory) await rm(directory, { recursive: true, force: true });
  }
});

test(
  'human help hands the page over, reports its status and requires a fresh look',
  options,
  async () => {
    const f = await webFixture('/plain');
    try {
      const task = await f.begin('help');
      assert.match((await f.call('web_await_human_help', {})).text, /没有人工协助请求/);
      const help = await f.call('web_request_human_help', {
        page: task.page,
        reason: 'Sign in for me',
        kind: 'login',
      });
      assert.match(help.text, /交回控制权/);
      assert.equal(f.approvals.at(-1)!.action, 'browser-help');
      assert.match(f.approvals.at(-1)!.detail, /自动核对登录结果/);
      assert.match((await f.call('web_await_human_help', {})).text, /"status":"resolved"/);
      const early = await f.runtime.callTool('web_act', {
        page: task.page,
        kind: 'press',
        key: 'Tab',
      });
      assert(early.isError, 'the page the human touched must be read again first');
      await f.recover(task.page, 'Nothing saved');
      await f.call('web_act', { page: task.page, kind: 'press', key: 'Tab' });
      await f.runtime.finishTask('help');
    } finally {
      await f.cleanup();
    }
  },
);

test('sensitive account filling does not echo an input or a page copy of it', options, async () => {
  const f = await webFixture('/plain');
  try {
    await f.state(
      "document.querySelector('input').oninput = e => document.querySelector('p').textContent = e.target.value;true",
    );
    const { page } = await f.begin('account');
    const ref = refOf((await f.call('web_snapshot', { page })).text, 'Title');
    const filled = await f.call('web_act', {
      page,
      kind: 'fill',
      ref,
      value: 'private-fixture',
      sensitive: true,
    });
    assert.match(filled.text, /回读一致/);
    assert.doesNotMatch(filled.text, /private-fixture|observationId/);
  } finally {
    await f.cleanup();
  }
});

test('an existing sign-out button cannot trigger automatic handback', options, async () => {
  const f = await webFixture('/plain');
  try {
    await f.state("document.body.insertAdjacentHTML('afterbegin','<button>退出登录</button>'); true");
    const { page } = await f.begin('existing-session');
    await f.call('web_request_human_help', { page, reason: '请验证', kind: 'login' });
    assert.equal(f.approvals.at(-1)?.loginCheck, 'manual');
    assert.doesNotMatch(f.approvals.at(-1)!.detail, /会自动核对/);
  } finally {
    await f.cleanup();
  }
});

test(
  'a verification watcher cannot follow a tab switch or resolve a different task',
  options,
  async () => {
    let release!: (value: boolean) => void;
    const pause = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    const f = await webFixture('/plain', undefined, () => pause);
    try {
      const { page } = await f.begin('original');
      const help = f.runtime.callTool('web_request_human_help', {
        page,
        kind: 'captcha',
        reason: '本人验证',
      });
      await until(() => f.approvals.length);
      assert.equal(await f.runtime.watchLogin('different'), false);
      const watching = f.runtime.watchLogin('original');
      await f.browser.newTab(f.origin + '/other');
      assert.equal(await watching, false);
      assert(f.runtime.isHandingOver());
      release(false);
      assert((await help).isError);
      assert.equal(await f.runtime.watchLogin('original'), false);
    } finally {
      release(false);
      await f.cleanup();
    }
  },
);

test('sign-in handoff only offers a fresh same-site check after human input', options, async () => {
  let release!: (value: boolean) => void;
  const pause = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const f = await webFixture('/plain', undefined, () => pause);
  try {
    await f.state(
      `document.body.innerHTML='<button id="continue">继续登录</button><input type="password">'; true`,
    );
    f.browser.allowAgentControl();
    const { context } = await f.runtime.beginTask('sign-in', false, false, false, '帮我登录');
    assert.match(context, /已有登录状态/);
    const page = JSON.parse(context.match(/<web_browser_context>\n([^\n]+)/)![1]).currentPage
      .pageId;
    const help = f.call('web_request_human_help', {
      page,
      reason: '请完成本人验证',
      kind: 'login',
    });
    await until(() => f.approvals.length);
    assert.equal(f.approvals[0].loginCheck, 'watching');
    const watching = f.runtime.watchLogin('sign-in');
    let ready = false;
    void watching.then((value) => {
      ready = value;
    });
    await f.state(`document.body.insertAdjacentHTML('beforeend','<button>退出登录</button>');true`);
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(ready, false, 'page text alone cannot hand control back');
    await f.browser.dispatchInput({ type: 'key', action: 'down', key: 'Tab', code: 'Tab' });
    await f.browser.dispatchInput({ type: 'key', action: 'up', key: 'Tab', code: 'Tab' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(ready, false, 'a credential field remains visible');
    await f.state("document.querySelector('input').remove(); true");
    await until(() => ready, 'a fresh account control');
    release(true);
    assert.match((await help).text, /重新.*核对/);
    assert((await f.runtime.callTool('web_act', { page, kind: 'press', key: 'Enter' })).isError);
    const receipt = await f.call('web_read', { page, format: 'text' });
    await f.call('web_checkpoint', {
      observationId: receipt.text.match(/Athena observationId: ([a-f0-9-]+)/)![1],
      summary: '页面已显示退出入口',
      evidence: '退出登录',
      outcome: 'verified',
    });
    assert.equal(f.runtime.unresolvedResult('sign-in'), undefined);
  } finally {
    release(false);
    await f.cleanup();
  }
});

test(
  'local login fills a single visible form together, without a handoff or value echoes',
  options,
  async () => {
    const f = await webFixture('/plain');
    try {
      await f.state(`document.body.innerHTML='<form method="post"><input type="tel" autocomplete="username"><input type="password"><input type="password" hidden><button>登录</button></form><p></p>';
      window.fields = [];
      document.querySelector('form').oninput = e => {
        window.fields.push(e.target.type);
        document.querySelector('p').textContent = e.target.value;
      };
      document.querySelector('form').onsubmit = e => { e.preventDefault(); window.submitted = true; }; true`);
      f.browser.allowAgentControl();
      const login = {
        origin: f.origin,
        tabId: f.browser.getState().activeTabId,
        account: 'fixture-user',
        password: 'fixture-pass!123',
      };
      const { context } = await f.runtime.beginTask(
        'fill-login',
        false,
        false,
        false,
        '请登录',
        login,
      );
      const page = JSON.parse(context.match(/<web_browser_context>\n([^\n]+)/)![1]).currentPage
        .pageId;
      assert.match(context, /web_fill_login/);
      assert.doesNotMatch(context, /fixture-user|fixture-pass/);
      const filled = await f.call('web_fill_login', { page });
      assert.match(filled.text, /已填写/);
      assert.equal(f.approvals.length, 0);
      assert.equal(
        await f.state(`document.querySelector('input[type=tel]').value==='fixture-user' &&
      document.querySelector('input[type=password]').value==='fixture-pass!123' && !window.submitted`),
        true,
      );
      assert.doesNotMatch(JSON.stringify(filled), /fixture-user|fixture-pass/);
      assert.doesNotMatch(
        (await f.call('web_snapshot', { page })).text,
        /fixture-user|fixture-pass/,
      );
      assert((await f.runtime.callTool('web_fill_login', { page })).isError);
      assert.deepEqual(await f.state('window.fields'), ['tel', 'password']);
      await f.runtime.finishTask('fill-login');
      const next = await f.begin('unrelated');
      assert((await f.runtime.callTool('web_fill_login', { page: next.page })).isError);
      assert.deepEqual(await f.state('window.fields'), ['tel', 'password']);
    } finally {
      await f.cleanup();
    }
  },
);

test(
  'local login rejects wrong origin, tab, change-password form and untrusted arguments',
  options,
  async () => {
    const f = await webFixture('/plain');
    try {
      await f.state(`document.body.innerHTML='<form method="post"><input type="tel"><input type="password"><button>登录</button></form>';
      window.edits=0;document.oninput=()=>window.edits++; true`);
      for (const [id, origin, tabId] of [
        ['other-origin', f.foreign, undefined],
        ['other-tab', f.origin, 'not-the-visible-tab'],
        ['current', f.origin, f.browser.getState().activeTabId],
      ] as const) {
        f.browser.allowAgentControl();
        const { context } = await f.runtime.beginTask(id, false, false, false, '登录', {
          origin,
          tabId,
          account: 'fixture-user',
          password: 'fixture-pass',
        });
        const page = JSON.parse(context.match(/<web_browser_context>\n([^\n]+)/)![1]).currentPage
          .pageId;
        if (id === 'current') {
          assert(
            (await f.runtime.callTool('web_fill_login', { page, password: 'ignored' })).isError,
          );
          await f.state(`document.querySelector('form').action='${f.foreign}/other'; true`);
          assert((await f.runtime.callTool('web_fill_login', { page })).isError);
          await f.state(
            `document.querySelector('form').action='/'; document.querySelector('[type=password]').autocomplete='new-password'; true`,
          );
        }
        assert((await f.runtime.callTool('web_fill_login', { page })).isError);
        assert.equal(await f.state('window.edits'), 0);
        await f.runtime.finishTask(id);
      }
    } finally {
      await f.cleanup();
    }
  },
);

test('login can resume at a new account menu, with fresh evidence before the next action', options, async () => {
  let release!: (value: boolean) => void;
  const pause = new Promise<boolean>((resolve) => { release = resolve; });
  const f = await webFixture('/plain', undefined, () => pause);
  try {
    await f.state("document.body.innerHTML='<input type=password><button>登录</button>'; true");
    const { page } = await f.begin('menu');
    const handoff = f.call('web_request_human_help', { page, kind: 'login', reason: '请在网站中验证' });
    await until(() => f.approvals.length);
    const watching = f.runtime.watchLogin('menu');
    let ready = false;
    void watching.then((value) => { ready = value; });
    await f.browser.dispatchInput({ type: 'key', action: 'down', key: 'Tab', code: 'Tab' });
    await f.browser.dispatchInput({ type: 'key', action: 'up', key: 'Tab', code: 'Tab' });
    await f.state(`document.body.innerHTML='<button aria-haspopup="menu" aria-label="账号菜单">private-name</button>'; true`);
    await new Promise((resolve) => setTimeout(resolve, 1600));
    assert.equal(ready, false, 'a menu on the original login route does not release the page');
    await f.state("history.pushState({}, '', '/#/workspace'); true");
    await until(() => ready, 'post-login workspace');
    release(true);
    const result = await handoff;
    assert.match(result.text, /账号菜单/);
    assert.doesNotMatch(result.text, /private-name/);
    assert(f.runtime.unresolvedResult('menu'));
    await f.call('web_checkpoint', {
      observationId: result.text.match(/Athena observationId: ([a-f0-9-]+)/)![1],
      evidence: '账号菜单',
      summary: '工作台已显示账号菜单',
      outcome: 'verified',
    });
    assert.equal(f.runtime.unresolvedResult('menu'), undefined);
  } finally {
    release(false);
    await f.cleanup();
  }
});

test('a user can supply missing login fields during a handoff without a tool queue deadlock', options, async () => {
  let release!: (answer: boolean) => void;
  const pause = new Promise<boolean>(resolve => { release = resolve; });
  const f = await webFixture('/plain', undefined, () => pause);
  try {
    await f.state(`document.body.innerHTML='<form><input type=tel><input type=password><button>登录</button></form><p>请填写信息</p>'; true`);
    const { page } = await f.begin('additional-login');
    await f.browser.dispatchInput({ type: 'mouse', action: 'down', x: 30, y: 15, buttons: 1 });
    await f.browser.dispatchInput({ type: 'mouse', action: 'up', x: 30, y: 15, buttons: 0 });
    const help = f.call('web_request_human_help', { page, kind: 'login', reason: '需要填写' });
    await until(() => f.approvals.length);
    assert.equal(f.approvals[0].loginForm?.empty, true);
    assert.equal(f.approvals[0].loginForm?.origin, f.origin);
    const fields = { account: 'local-user', password: 'local-password' };
    await assert.rejects(f.runtime.replyToLogin('other-task', fields, () => {}));
    await assert.rejects(f.runtime.replyToLogin('additional-login', fields, () => { throw new Error('expired'); }));
    assert.equal(await f.state("document.querySelector('[type=password]').value.length"), 0);
    await f.runtime.replyToLogin('additional-login', fields, () => {});
    assert(await f.state("document.querySelector('[type=tel]').value==='local-user' && document.querySelector('[type=password]').value==='local-password'"));
    await assert.rejects(f.runtime.replyToLogin('additional-login', fields, () => {}));
    release(true);
    const result = await help;
    assert.match(result.text, /已填写/);
    assert.doesNotMatch(JSON.stringify(result), /local-user|local-password/);
    assert(f.runtime.unresolvedResult('additional-login'));
    await assert.rejects(f.runtime.replyToLogin('additional-login', fields, () => {}));
  } finally {
    release(false);
    await f.cleanup();
  }
});
