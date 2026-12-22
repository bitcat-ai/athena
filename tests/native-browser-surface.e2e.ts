/** Test the actual Chromium view, not the renderer's mirror, on an isolated profile and loopback page. */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { seedLegacyWorkspace } from './legacy-workspace-fixture';
import { chooseOption } from './ui-choices';
import type { AppSnapshot, BrowserState } from '../src/shared/types';

const dir = await mkdtemp(path.join(tmpdir(), 'athena-native-view-'));
await seedLegacyWorkspace(dir);
const site = createServer((_request, reply) => {
  reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  reply.end(`<!doctype html><title>本地交互</title>
    <style>body{margin:0;min-width:1100px;height:5000px}input{position:absolute;top:8px;left:8px;width:200px;height:56px}
    #pad{position:absolute;top:100px;left:0;width:390px;height:90px;background:#ddd;user-select:none}</style>
    <input><div id="pad">拖动</div><script>
    window.moves=0;
    document.querySelector('#pad').onmousemove=e=>{if(e.buttons) e.currentTarget.textContent=String(++window.moves)};
    </script>`);
});
await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve));
const address = site.address();
assert(address && typeof address !== 'string');
const url = 'http://127.0.0.1:' + address.port + '/';
const app = await electron.launch({
  args: [
    process.env.ATHENA_TEST_ENTRY || 'tests/electron-background.cjs',
    '--use-mock-keychain',
    '--mute-audio',
  ],
  env: {
    ...process.env,
    WORKBENCH_DEV_SERVER_URL: '',
    WORKBENCH_USER_DATA_DIR: dir,
    ATHENA_SHARE_LOOPBACK: '1',
  },
});
try {
  const page = await app.firstWindow();
  await page.evaluate('window.__name=fn=>fn');
  await app.evaluate(() => {
    (globalThis as any).__name = (fn: unknown) => fn;
  });
  const call = (action: string, payload?: unknown) =>
    page.evaluate(
      ([name, data]) => window.workbench.invoke(name as string, data),
      [action, payload],
    );
  const state = async () => ((await call('app:snapshot')) as AppSnapshot).browser;
  const attached = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].contentView.children.map((view) => {
        const contents = (view as Electron.WebContentsView).webContents;
        return { target: contents.getOrCreateDevToolsTargetId(), ...view.getBounds() };
      }),
    );
  const checkLayout = async (browser: BrowserState) => {
    await expect.poll(async () => (await attached()).at(-1)?.target).toBe(browser.activeTabId);
    const bounds = await page.locator('.browser-surface').boundingBox();
    assert(bounds);
    const [actual] = await attached();
    for (const key of ['x', 'y', 'width', 'height'] as const)
      assert(
        Math.abs(actual[key] - bounds[key]) <= 1,
        'native page matches the allocated viewport',
      );
  };
  await expect.poll(async () => (await state()).status, { timeout: 15000 }).toBe('ready');
  assert((await state()).nativeView);
  await page.getByRole('button', { name: '展开浏览器', exact: true }).click();
  await call('browser:navigate', { url });
  await expect.poll(async () => (await state()).title).toBe('本地交互');
  await expect(page.locator('.frame-loading')).toHaveCount(0);
  await page.waitForTimeout(500);
  const initial = await state();
  await checkLayout(initial);
  await page.evaluate(() => {
    (window as any).framesSeen = 0;
    window.workbench.onEvent((event) => {
      if (event.type === 'browser:frame' && event.frame.data) (window as any).framesSeen++;
    });
  });
  const run = () =>
    app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0].contentView.children.at(
        -1,
      ) as Electron.WebContentsView;
      const wc = view.webContents;
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      await wc.executeJavaScript(
        "scrollTo(0,0);window.moves=0;document.querySelector('input').value=''",
      );
      await wait(80);
      for (const type of ['mouseDown', 'mouseUp'] as const)
        wc.sendInputEvent({ type, x: 45, y: 26, button: 'left', clickCount: 1 });
      await wait(50);
      await wc.insertText('原生输入');
      wc.sendInputEvent({ type: 'mouseDown', x: 12, y: 140, button: 'left', clickCount: 1 });
      for (let i = 0; i < 25; i++) {
        wc.sendInputEvent({
          type: 'mouseMove',
          x: 15 + i * 8,
          y: 140,
          button: 'left',
          modifiers: ['leftbuttondown'],
        });
        await wait(12);
      }
      wc.sendInputEvent({ type: 'mouseUp', x: 215, y: 140, button: 'left', clickCount: 1 });
      wc.sendInputEvent({
        type: 'mouseWheel',
        x: 210,
        y: 240,
        deltaX: 0,
        deltaY: -140,
        canScroll: true,
      });
      await wait(200);
      return wc.executeJavaScript(
        "({scrollY,moves,value:document.querySelector('input').value,isolated:!window.workbench && !window.require})",
      );
    });
  for (const mode of ['split', 'live']) {
    if (mode === 'live') {
      await page.getByRole('button', { name: 'Live 打字', exact: true }).click();
      await expect(page.locator('.live-text-bar')).toBeVisible();
      await page.waitForTimeout(650);
      await checkLayout(initial);
    }
    await page.evaluate(() => {
      (window as any).framesSeen = 0;
    });
    const result = await run();
    assert(
      result.isolated && result.scrollY > 0 && result.moves > 0 && result.value === '原生输入',
    );
    assert.equal(
      await page.evaluate(() => (window as any).framesSeen),
      0,
      'manual interaction should not stream JPEGs',
    );
  }
  await page.getByRole('button', { name: '退出 Live 打字' }).click();
  await chooseOption(page, '页面缩放', /适应宽度/);
  await expect.poll(async () => (await state()).viewport?.width).toBe(1100);
  await chooseOption(page, '页面缩放', '100%');
  await expect.poll(async () => (await state()).viewport!.width).toBeLessThan(1100);
  await call('browser:inspect', { enabled: true });
  await expect.poll(attached).toHaveLength(0);
  await call('browser:inspect', { enabled: false });
  await checkLayout(initial);
  await call('share:start', { address: '127.0.0.1', name: '本机测试' });
  await expect.poll(attached).toHaveLength(0);
  await call('share:stop');
  await checkLayout(initial);
  await call('browser:new-tab', {});
  const next = await state();
  assert.notEqual(next.activeTabId, initial.activeTabId);
  await checkLayout(next);
  await call('browser:close-tab', { id: next.activeTabId });
  await checkLayout(initial);
  await page.locator('.browser-toggle').click();
  await expect.poll(attached).toHaveLength(0);
  console.log(
    'PASS native input, shared target, no JPEG loop, isolation, zoom, inspector, sharing and tabs',
  );
} finally {
  await app.close();
  site.closeAllConnections();
  site.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
