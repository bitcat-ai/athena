import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserRuntime } from '../src/main/browser';
import type { BrowserFrame } from '../src/shared/types';

const binary = process.env.ATHENA_TEST_CHROME;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page that never stops painting, with one heading and two look-alike buttons. */
async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'athena-direct-edit-'));
  const site = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html;charset=utf-8');
    response.end(
      `<!doctype html><title>Shop</title><style>@keyframes slide{to{transform:translateX(300px)}}.dot{width:40px;height:40px;background:#c33;animation:slide 1s linear infinite alternate}</style><body><h1 class="hero">Old title</h1><button class="cta">Buy</button><button class="cta">Sell</button><div class="dot"></div></body>`,
    );
  });
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
  const frames: BrowserFrame[] = [];
  const runtime = new BrowserRuntime({
    storageDir: directory,
    binaryPath: binary,
    onState() {},
    onFrame: (frame) => frames.push(frame),
    onStep() {},
    onSelected() {},
    onHumanTakeover() {},
  });
  await runtime.start(`http://127.0.0.1:${(site.address() as { port: number }).port}/`);
  return {
    runtime,
    frames,
    async close() {
      await runtime.dispose();
      await new Promise<void>((resolve) => site.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test(
  'real Chrome: dynamic text is pre-read before a slow turn, without reusing another document',
  { skip: !binary, timeout: 20_000 },
  async () => {
    const f = await fixture();
    try {
      f.runtime.setAttended(true);
      const id = f.runtime.getState().activeTabId!;
      const tab = (f.runtime as any).tabs.get(id);
      for (let i = 0; i < 60 && !tab.outline; i++) await pause(50);
      assert.match(tab.outline.text, /Old title/);
      await tab.page.call('Runtime.evaluate', {
        expression: `document.querySelector('h1').firstChild.data='Live title'`,
      });
      await pause(850);
      // Hold only the next fresh CDP read. No browser input or action uses the cached text.
      const call = tab.page.call.bind(tab.page);
      tab.page.call = async (method: string, ...args: unknown[]) => {
        if (method === 'Page.getFrameTree') await pause(350);
        return call(method, ...args);
      };
      const started = performance.now();
      const outline = await f.runtime.nativeOutline(id);
      const elapsed = performance.now() - started;
      assert.match(outline!, /Live title/);
      assert.match(outline!, /摘要/);
      assert(elapsed < 150, `delayed browser blocked the turn for ${Math.round(elapsed)}ms`);
      const pending = f.runtime.nativeOutline(id);
      tab.activation++;
      assert.equal(await pending, undefined);
    } finally {
      await f.close();
    }
  },
);

test(
  'real Chrome: a page is read when it loads, and an element is edited by selector in one call',
  { skip: !binary, timeout: 40_000 },
  async () => {
    const f = await fixture();
    try {
      const id = f.runtime.getState().activeTabId!;
      // Nothing asks for the outline; the page settling is enough.
      await pause(1500);
      const ahead = (f.runtime as any).tabs.get(id).outline;
      assert(ahead?.text.includes('h1.hero'), 'the outline was read ahead of any request');
      const started = performance.now();
      const outline = await f.runtime.nativeOutline(id);
      const took = performance.now() - started;
      assert(outline?.includes('h1.hero'));
      assert(took < 400, `a turn does not wait for the page (${Math.round(took)} ms)`);

      f.runtime.allowAgentControl();
      const edited = await f.runtime.callTool('workbench_browser_edit', {
        selector: 'h1.hero',
        text: 'New title',
        styles: { color: 'rgb(200, 0, 0)' },
      });
      assert(!edited.isError, edited.text);
      const result = JSON.parse(edited.text);
      assert.equal(result.element.textContent, 'New title');
      assert(result.element.ref, 'the result carries a ref for the next change');

      const ambiguous = await f.runtime.callTool('workbench_browser_edit', {
        selector: '.cta',
        text: 'Changed',
      });
      assert(ambiguous.isError, 'two matches are never guessed between');
      assert.match(ambiguous.text, /2 个元素匹配/);
      assert.match(ambiguous.text, /ref=/);
      const texts = async () =>
        (await f.runtime.queryElements({ selector: '.cta' })).elements.map((item) => item.text);
      assert.deepEqual(await texts(), ['Buy', 'Sell'], 'a refused edit leaves the page alone');

      const byText = await f.runtime.callTool('workbench_browser_edit', {
        selector: '.cta',
        containing: 'Sell',
        text: 'Trade',
      });
      assert(!byText.isError, byText.text);
      const byOrder = await f.runtime.callTool('workbench_browser_edit', {
        selector: '.cta',
        nth: 1,
        text: 'Order',
      });
      assert(!byOrder.isError, byOrder.text);
      assert.deepEqual(await texts(), ['Order', 'Trade']);

      const missing = await f.runtime.callTool('workbench_browser_edit', {
        selector: '.absent',
        text: 'x',
      });
      assert(missing.isError);
      assert.match(missing.text, /没有元素匹配/);
      const inspected = await f.runtime.callTool('workbench_browser_inspect', {
        selector: 'h1.hero',
      });
      assert(!inspected.isError, inspected.text);
    } finally {
      await f.close();
    }
  },
);

test(
  'real Chrome: several edits are taken back in one call, and one that cannot be is said without losing the others',
  { skip: !binary, timeout: 40_000 },
  async () => {
    const f = await fixture();
    try {
      await pause(1200);
      f.runtime.allowAgentControl();
      const edit = async (args: Record<string, unknown>) => {
        const result = await f.runtime.callTool('workbench_browser_edit', args);
        assert(!result.isError, result.text);
        return JSON.parse(result.text).editId as string;
      };
      const texts = async () =>
        (await f.runtime.queryElements({ selector: '.cta' })).elements.map((item) => item.text);
      const title = async () =>
        (await f.runtime.queryElements({ selector: 'h1.hero' })).elements[0].text;
      const before = { title: await title(), texts: await texts() };
      const first = await edit({ selector: 'h1.hero', text: 'New title' });
      const second = await edit({ selector: '.cta', nth: 1, text: 'Order' });
      const third = await edit({ selector: '.cta', nth: 2, text: 'Trade' });
      assert.deepEqual(await texts(), ['Order', 'Trade']);

      // The first and the third go, the second stays, and an unknown one is named.
      const undone = await f.runtime.callTool('workbench_browser_undo', {
        editIds: [third, first, 'no-such-edit'],
      });
      assert(!undone.isError, undone.text);
      const result = JSON.parse(undone.text);
      assert.deepEqual(
        result.undone.map((item: { editId: string }) => item.editId),
        [third, first],
      );
      assert.equal(result.undone[1].element.name, before.title);
      assert.equal(result.failed.length, 1);
      assert.equal(result.failed[0].editId, 'no-such-edit');
      assert.equal(await title(), before.title);
      assert.deepEqual(await texts(), ['Order', before.texts[1]]);
      // The result is small: it says what was taken back, not everything about each element.
      assert(undone.text.length < 1500, String(undone.text.length));

      // One edit, as before.
      const single = await f.runtime.callTool('workbench_browser_undo', { editId: second });
      assert(!single.isError, single.text);
      assert.deepEqual(await texts(), before.texts);

      for (const bad of [
        { editIds: [] },
        { editIds: [first], editId: first },
        { editIds: [7] },
        { editIds: Array.from({ length: 21 }, (_, index) => 'e' + index) },
      ]) {
        const refused = await f.runtime.callTool('workbench_browser_undo', bad);
        assert(refused.isError, JSON.stringify(bad));
      }
      // With nothing left to take back, the call says so instead of reporting an empty success.
      const none = await f.runtime.callTool('workbench_browser_undo', { editIds: [first, third] });
      assert(none.isError, none.text);
    } finally {
      await f.close();
    }
  },
);

test(
  'real Chrome: frames are not held to the idle rate while an agent action runs',
  { skip: !binary, timeout: 40_000 },
  async () => {
    const f = await fixture();
    try {
      await pause(1500);
      const count = async (during: () => Promise<unknown>) => {
        const before = f.frames.length;
        await during();
        return f.frames.length - before;
      };
      const idle = await count(() => pause(2000));
      f.runtime.allowAgentControl();
      const acting = await count(() => f.runtime.performNative(undefined, () => pause(2000)));
      console.log(`frames in 2 s: idle ${idle}, during an agent action ${acting}`);
      assert(idle <= 54, `idle frames stay paced (${idle})`);
      assert(acting >= idle * 1.4, `agent actions lift the pace (${idle} → ${acting})`);
      // With the window in focus an animation that is only watched is shown as it paints.
      f.runtime.setAttended(true);
      const watched = await count(() => pause(2000));
      f.runtime.setAttended(false);
      await pause(300);
      const unwatched = await count(() => pause(2000));
      console.log(`frames in 2 s: watched ${watched}, out of focus again ${unwatched}`);
      assert(watched >= idle * 1.4, `a focused window shows the page's own rate (${watched})`);
      assert(unwatched <= 54, `out of focus the pace is bounded again (${unwatched})`);
    } finally {
      await f.close();
    }
  },
);

test(
  'real Chrome: a page offers what it holds, takes a look and gives it back, and knows what is pointed at',
  { skip: !binary, timeout: 40_000 },
  async () => {
    const f = await fixture();
    try {
      const id = f.runtime.getState().activeTabId!;
      await pause(1500);
      const offers = f.runtime.getState().tabs.find((tab) => tab.id === id)?.hints ?? [];
      assert.deepEqual(
        offers.map((hint) => hint.id),
        ['headline'],
        'a page with a heading and no form, table or article offers the heading',
      );

      const colour = async () =>
        (
          await (f.runtime as any).tabs
            .get(id)
            .page.call('Runtime.evaluate', {
              expression: `getComputedStyle(document.querySelector('h1')).fontFamily`,
              returnByValue: true,
            })
        ).result.value as string;
      const plain = await colour();
      const look = await f.runtime.remix('blueprint');
      assert.equal(look.preset, 'blueprint');
      assert.match(await colour(), /monospace|Menlo|Mono/i);
      assert.equal(f.runtime.getState().previewEdits?.length, 1, 'a look is one page preview');
      await f.runtime.remix('editorial');
      assert.equal(f.runtime.getState().previewEdits?.length, 1, 'looks replace one another');
      await f.runtime.remix(null);
      assert.equal(await colour(), plain);
      assert.equal(f.runtime.getState().previewEdits?.length ?? 0, 0);
      await assert.rejects(f.runtime.remix('nonsense'));

      const box = (
        await (f.runtime as any).tabs.get(id).page.call('Runtime.evaluate', {
          expression: `(()=>{const b=document.querySelectorAll('.cta')[1].getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`,
          returnByValue: true,
        })
      ).result.value as { x: number; y: number };
      const pointed = await f.runtime.pointedElement(box.x, box.y, id);
      assert.equal(pointed?.tag, 'button');
      assert.equal(pointed?.text, 'Sell');
      f.runtime.allowAgentControl();
      const changed = await f.runtime.callTool('workbench_browser_edit', {
        ref: pointed!.ref,
        text: 'Pointed',
      });
      assert(!changed.isError, changed.text);
      assert.equal(await f.runtime.pointedElement(box.x, box.y, 'another-tab'), undefined);

      // A selected element can be let go: its frame leaves the page, the preview stays.
      await f.runtime.selectElement(pointed!.ref);
      assert.equal(f.runtime.getState().selectedElement?.tag, 'button');
      await f.runtime.clearSelection();
      assert.equal(f.runtime.getState().selectedElement, undefined);
      assert.equal(
        (await f.runtime.queryElements({ selector: '.cta' })).elements[1].text,
        'Pointed',
        'letting go of the element keeps what was changed on it',
      );
      await f.runtime.clearSelection();
    } finally {
      await f.close();
    }
  },
);

test(
  'real Chrome: the pane state carries the timeline, scrubbing moves the page, and held-back edits are not page changes',
  { skip: !binary, timeout: 40_000 },
  async () => {
    const f = await fixture();
    try {
      await pause(800);
      f.runtime.allowAgentControl();
      for (const input of [
        { selector: 'h1.hero', text: 'First' },
        { selector: 'h1.hero', styles: { color: 'rgb(200, 0, 0)' } },
      ]) {
        const result = await f.runtime.callTool('workbench_browser_edit', input);
        assert(!result.isError, result.text);
      }
      const title = async () =>
        (await f.runtime.queryElements({ selector: 'h1.hero' })).elements[0].text;
      await pause(200);
      let timeline = f.runtime.getState().timeline;
      assert.equal(timeline?.position, 2);
      assert.deepEqual(
        timeline?.entries.map((entry) => [entry.kind, entry.by]),
        [
          ['text', 'agent'],
          ['style', 'agent'],
        ],
      );
      assert.equal((await f.runtime.pageChanges()).changes.length, 2);

      const moved = await f.runtime.scrubTimeline(0);
      assert.equal(moved.position, 0);
      assert.notEqual(await title(), 'First');
      assert.equal(f.runtime.getState().timeline?.entries.length, 2);
      assert.equal((await f.runtime.pageChanges()).changes.length, 0);

      await f.runtime.scrubTimeline(1);
      assert.equal(await title(), 'First');
      assert.equal((await f.runtime.pageChanges()).changes.length, 1);
      await assert.rejects(f.runtime.scrubTimeline(9), /Invalid timeline position/);

      // Leaving the document leaves its timeline behind.
      await f.runtime.navigate(f.runtime.getState().url + '?again');
      await pause(500);
      assert.equal(f.runtime.getState().timeline, undefined);
    } finally {
      await f.close();
    }
  },
);

