import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BrowserRuntime } from '../src/main/browser';
import { recordingContext } from '../src/main/recording-analysis';
import { clickResponse, silentClick } from '../src/shared/recording-response';
import type { RecordedStep } from '../src/shared/types';

test('a click is described by what the page did after it', () => {
  assert.equal(clickResponse({ within: 1800, requests: 0, changes: 0, navigated: false }), '页面没有反应');
  // Without the page's own count only what was seen from outside is said.
  assert.equal(clickResponse({ within: 400, requests: 0, navigated: false }), '没有请求，页面没有跳转');
  assert.equal(
    clickResponse({ within: 900, requests: 2, changes: 5, navigated: true }),
    '页面换了地址，其间页面发出 2 个请求，页面内容有变化',
  );
  const click = (more: Partial<RecordedStep>): RecordedStep => ({
    id: 'a',
    kind: 'click',
    description: '点击「导出」',
    timestamp: 1,
    url: 'https://shop.example.com/',
    source: 'human',
    ...more,
  });
  assert.equal(silentClick(click({ response: { within: 1800, requests: 0, changes: 0, navigated: false } })), true);
  assert.equal(silentClick(click({ response: { within: 1800, requests: 1, changes: 0, navigated: false } })), false);
  assert.equal(
    silentClick(
      click({
        response: { within: 1800, requests: 0, changes: 0, navigated: false },
        outcome: { kind: 'download', status: 'completed', origin: 'page' },
      }),
    ),
    false,
  );
  // A click nobody followed says nothing either way.
  assert.equal(silentClick(click({})), false);
});

test(
  'Chrome: a recording notes what each click caused and which targets are only previews',
  { skip: !process.env.ATHENA_TEST_CHROME || process.platform !== 'darwin', timeout: 60000 },
  async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'athena-response-'));
    const site = createServer((req, res) => {
      if (req.url === '/api/list') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"rows":3}');
      } else {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><title>Orders</title><main><h1>订单</h1>
        <div id="bar"><button id="query" onclick="load()">查询</button><button id="quiet">占位</button>
        <button id="tab" onclick="location.hash='#second'">第二页</button></div><p id="out">未查询</p></main>
        <script>async function load(){const data=await(await fetch('/api/list')).json();document.querySelector('#out').textContent='共 '+data.rows+' 行';}</script>`);
      }
    });
    await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + (site.address() as any).port;
    const sent: RecordedStep[] = [];
    const browser = new BrowserRuntime({
      storageDir: path.join(dir, 'profile'),
      binaryPath: process.env.ATHENA_TEST_CHROME,
      onState() {},
      onStep: (step) => sent.push(step),
      onFrame() {},
      onSelected() {},
      onHumanTakeover() {},
    });
    try {
      await browser.start(origin);
      const click = async (selector: string) => {
        const { elements } = await browser.queryElements({ selector });
        const rect = elements[0].bounds!;
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        await browser.dispatchInput({ type: 'mouse', action: 'down', button: 'left', ...point });
        await browser.dispatchInput({ type: 'mouse', action: 'up', button: 'left', ...point });
      };
      // The agent draws a button beside the real ones: a preview, with nothing behind it.
      const drawn = await browser.callTool('workbench_browser_edit', {
        selector: '#quiet',
        insert: { position: 'after', node: { tag: 'button', text: '导出', attributes: { id: 'export' } } },
      });
      assert.equal(drawn.isError ?? false, false, drawn.text);

      browser.startRecording();
      await click('#export');
      await new Promise((resolve) => setTimeout(resolve, 500));
      await click('#export');
      await new Promise((resolve) => setTimeout(resolve, 2100));
      await click('#query');
      await new Promise((resolve) => setTimeout(resolve, 2100));
      await click('#tab');
      await new Promise((resolve) => setTimeout(resolve, 300));
      await click('#quiet');
      const recording = await browser.stopRecording();
      const clicks = recording.steps.filter((step) => step.kind === 'click');
      assert.deepEqual(
        clicks.map((step) => step.target?.name),
        ['导出', '导出', '查询', '第二页', '占位'],
      );
      const [first, second, query, tab, quiet] = clicks;
      // The drawn button: marked as the agent's preview, and nothing happened, either time.
      for (const step of [first, second]) {
        assert.equal(step.preview, 'agent');
        assert.deepEqual(
          { ...step.response, within: 0 },
          { within: 0, requests: 0, changes: 0, navigated: false },
        );
        assert.equal(silentClick(step), true);
      }
      // The first was cut short by the second click, the second ran its full time.
      assert.ok(first.response!.within < 1500, String(first.response!.within));
      assert.ok(second.response!.within >= 1500, String(second.response!.within));
      // A real button: a call to the server and new text on the page.
      assert.equal(query.preview, undefined);
      assert.equal(query.response!.requests, 1);
      assert.ok(query.response!.changes! > 0);
      assert.equal(query.response!.navigated, false);
      assert.equal(silentClick(query), false);
      // A change of address inside the page counts as moving.
      assert.equal(tab.response!.navigated, true);
      // The site's own button with nothing behind it: silent, but not a preview. Stopping right
      // after the click still closes its entry with the page's count.
      assert.equal(quiet.preview, undefined);
      assert.equal(quiet.response!.requests, 0);
      assert.equal(quiet.response!.changes, 0);
      assert.equal(silentClick(quiet), true);
      // The window follows the steps live: each click arrives again with its response.
      assert.ok(sent.some((step) => step.id === first.id && step.response));
      // And the model is given both facts.
      const context = JSON.parse(recordingContext(recording)) as { steps: Array<Record<string, unknown>> };
      const given = context.steps.find((step) => step.id === first.id)!;
      assert.equal(given.preview, 'agent');
      assert.equal((given.response as { requests: number }).requests, 0);
    } finally {
      await browser.dispose();
      site.closeAllConnections();
      await new Promise<void>((resolve) => site.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  },
);
