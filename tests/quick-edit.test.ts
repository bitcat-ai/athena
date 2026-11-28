import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  askQuickEdit,
  parseQuickEdit,
  quickEditInstructions,
  quickEditModel,
  wantsQuickEdit,
} from '../src/main/quick-edit';
import type { AgentSessionOptions } from '../src/main/agent-session';
import type { ModelOption } from '../src/shared/usage';

const option = (model: string, efforts: string[] = ['low', 'high']): ModelOption => ({
  id: model,
  model,
  name: model,
  description: '',
  isDefault: false,
  efforts: efforts.map((id) => ({ id, description: '' })),
});

test('a quick edit is a short request to change how something looks, and nothing else', () => {
  for (const text of [
    '好的,把百度一下那个按钮给我改成蓝绿渐变',
    '把标题改成红色',
    '这个按钮圆角大一点',
    '搜索按钮的背景换成深蓝的',
    '把价格的字号调大一些',
    'make the submit button green',
  ])
    assert.equal(wantsQuickEdit(text), true, text);
  for (const text of [
    '这个按钮是什么颜色',
    '你能看见当前的页面吗',
    '把按钮改成蓝色并保存到源码',
    '把所有按钮改成蓝色',
    '把这两个卡片改成左右布局',
    '加一个蓝色的按钮',
    '把刚才的颜色撤销',
    '给标题加一个呼吸动画，颜色改成红色',
    '把登录按钮改成蓝色，然后实现点击后的跳转',
    '把按钮改成蓝色。'.repeat(30),
  ])
    assert.equal(wantsQuickEdit(text), false, text);
});

test('the quick model is the fastest listed one, at its lowest effort', () => {
  assert.deepEqual(quickEditModel([option('opus'), option('sonnet'), option('haiku')]), {
    model: 'haiku',
    effort: 'low',
  });
  assert.deepEqual(quickEditModel([option('opus'), option('sonnet', [])]), { model: 'sonnet' });
  assert.equal(quickEditModel([option('opus')]), undefined);
});

test('only one well-formed edit of one element is taken from the quick model', () => {
  const gradient = { 'background-image': 'linear-gradient(90deg, #2f7bff, #19c9a3)' };
  assert.deepEqual(
    parseQuickEdit(JSON.stringify({ selector: '#search-submit', styles: gradient })),
    { selector: '#search-submit', styles: gradient },
  );
  assert.deepEqual(
    parseQuickEdit(
      '```json\n' +
        JSON.stringify({ selector: 'a', containing: '帮助', nth: 2, styles: { color: 'red' } }) +
        '\n```',
    ),
    { selector: 'a', containing: '帮助', nth: 2, styles: { color: 'red' } },
  );
  // The pointed element is the only one that may be named by its reference.
  assert.deepEqual(parseQuickEdit('{"ref":"doc:7","styles":{"color":"red"}}', 'doc:7'), {
    ref: 'doc:7',
    styles: { color: 'red' },
  });
  for (const reply of [
    '{"decline":"两个按钮都符合"}',
    '好的，我把按钮改成了蓝色。',
    '',
    '[{"selector":"a","styles":{"color":"red"}}]',
    '{"ref":"doc:9","styles":{"color":"red"}}',
    '{"ref":"doc:7","selector":"a","styles":{"color":"red"}}',
    '{"styles":{"color":"red"}}',
    '{"selector":"a","styles":{}}',
    '{"selector":"a"}',
    '{"selector":"a","styles":{"color":"red"},"text":"你好"}',
    '{"selector":"a","styles":{"background":"url(https://example.com/x.png)"}}',
    '{"selector":"a","styles":{"color":"red; position: fixed"}}',
    '{"selector":"a","styles":{"color":7}}',
    '{"selector":"a","nth":0,"styles":{"color":"red"}}',
    JSON.stringify({ selector: 'a'.repeat(201), styles: { color: 'red' } }),
    JSON.stringify({
      selector: 'a',
      styles: Object.fromEntries(Array.from({ length: 13 }, (_, i) => ['margin-' + i, '1px'])),
    }),
  ])
    assert.equal(parseQuickEdit(reply, 'doc:7'), undefined, reply);
});

function fakeSession(
  behave: (
    options: AgentSessionOptions,
    sent: { prompt: string; context?: string; selection?: unknown },
  ) => Promise<void>,
) {
  const seen: {
    options?: AgentSessionOptions;
    sent?: { prompt: string; context?: string; selection?: unknown };
    closed: number;
  } = { closed: 0 };
  return {
    seen,
    createSession: (_agent: string, options: AgentSessionOptions) => {
      seen.options = options;
      return {
        send: async (prompt: string, context?: string, _element?: unknown, selection?: unknown) => {
          seen.sent = { prompt, context, selection };
          await behave(options, seen.sent);
        },
        close: () => {
          seen.closed++;
        },
      };
    },
  };
}

const ask = (
  session: ReturnType<typeof fakeSession>,
  extra: Partial<Parameters<typeof askQuickEdit>[0]> = {},
) =>
  askQuickEdit({
    executablePath: '/usr/local/bin/claude',
    workspace: '/tmp/quick',
    selection: { model: 'haiku', effort: 'low' },
    request: '把搜索一下那个按钮改成蓝绿渐变',
    outline: '<web_page_outline>\nbutton#search-submit.submit "搜索一下"\n</web_page_outline>',
    signal: new AbortController().signal,
    createSession: session.createSession as never,
    ...extra,
  });

test('the quick model sees the outline and the words, nothing of the conversation, and has no tools', async () => {
  const session = fakeSession(async (options) => {
    options.onEvent({
      type: 'complete',
      text: '{"selector":"#search-submit","styles":{"background-image":"linear-gradient(90deg,#2f7bff,#19c9a3)"}}',
    } as never);
  });
  const edit = await ask(session, {
    pointed: { ref: 'doc:7', tag: 'a', name: '帮助' },
  });
  assert.deepEqual(edit, {
    selector: '#search-submit',
    styles: { 'background-image': 'linear-gradient(90deg,#2f7bff,#19c9a3)' },
  });
  assert.equal(session.seen.options!.previewOnly, true);
  assert.deepEqual(session.seen.options!.tools, []);
  assert.equal(session.seen.options!.instructions, quickEditInstructions);
  assert.equal(session.seen.options!.workspace, '/tmp/quick');
  assert.deepEqual(session.seen.sent!.selection, { model: 'haiku', effort: 'low' });
  assert.equal(session.seen.sent!.prompt, '把搜索一下那个按钮改成蓝绿渐变');
  assert.match(session.seen.sent!.context!, /<web_page_outline>[\s\S]*button#search-submit/);
  assert.match(
    session.seen.sent!.context!,
    /<pointed_element>\n\{"ref":"doc:7","tag":"a","name":"帮助"\}/,
  );
  assert.equal(session.seen.closed, 1);
  // A tool call can never come from it.
  assert.equal((await session.seen.options!.callTool('workbench_browser_edit', {})).isError, true);
});

test('a refusal, a failure, a late answer or a stop leaves the request to the main assistant', async () => {
  const declined = fakeSession(async (options) => {
    options.onEvent({ type: 'complete', text: '{"decline":"不止一个按钮"}' } as never);
  });
  assert.equal(await ask(declined), undefined);

  const failed = fakeSession(async () => {
    throw new Error('CLI 未登录');
  });
  assert.equal(await ask(failed), undefined);
  assert.equal(failed.seen.closed, 1);

  const slow = fakeSession(() => new Promise((resolve) => setTimeout(resolve, 2000)));
  const started = Date.now();
  assert.equal(await ask(slow, { timeoutMs: 50 }), undefined);
  assert.ok(Date.now() - started < 1500, 'the wait ends with the time allowed');
  assert.ok(slow.seen.closed >= 1);

  const stop = new AbortController();
  const stopped = fakeSession(() => new Promise((resolve) => setTimeout(resolve, 2000)));
  const pending = ask(stopped, { signal: stop.signal });
  stop.abort();
  assert.equal(await pending, undefined);
  assert.ok(stopped.seen.closed >= 1);

  // The pointed element's reference is honoured only for the element that was handed over.
  const other = fakeSession(async (options) => {
    options.onEvent({
      type: 'complete',
      text: '{"ref":"doc:9","styles":{"color":"red"}}',
    } as never);
  });
  assert.equal(await ask(other, { pointed: { ref: 'doc:7', tag: 'a', name: '帮助' } }), undefined);
});
