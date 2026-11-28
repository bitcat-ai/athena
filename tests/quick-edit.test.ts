import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  askQuickEdit,
  fitsNamedKind,
  locateQuickEdit,
  refuseMislabelled,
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
    // A follow-up that names nothing, and a request for two things: both heard on a real call.
    '嗯,我觉得来一个蓝色到灰色的渐变吧',
    '把它的字体再放大一点,然后,嗯,背景颜色改成一个渐变',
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

test('a word for a kind of thing restricts what may be changed: a button labelled 应用标题 is not the title', () => {
  const button = { tag: 'button', role: 'button' };
  const heading = { tag: 'h1', role: 'heading' };
  // Said on a real call about a page whose form has a button 「应用标题」.
  assert.equal(fitsNamedKind('帮我把应用标题的背景改为蓝色', button), false);
  assert.equal(fitsNamedKind('帮我把应用标题的背景改为蓝色', heading), true);
  // A title is often not a heading element; it is never a control.
  assert.equal(fitsNamedKind('把标题改成红色', { tag: 'div' }), true);
  assert.equal(fitsNamedKind('把标题改成红色', { tag: 'a', role: 'link' }), false);
  assert.equal(fitsNamedKind('把搜索一下那个按钮改成蓝绿渐变', button), true);
  assert.equal(fitsNamedKind('把搜索一下那个按钮改成蓝绿渐变', heading), false);
  // Buttons are often links.
  assert.equal(fitsNamedKind('把购买按钮改成红色', { tag: 'a', role: 'link' }), true);
  // Both kinds said: the element may be either.
  assert.equal(fitsNamedKind('把「应用标题」按钮改成蓝色', button), true);
  assert.equal(fitsNamedKind('把帮助链接改成红色', { tag: 'a', role: 'link' }), true);
  assert.equal(fitsNamedKind('把帮助链接改成红色', button), false);
  assert.equal(fitsNamedKind('把搜索框的边框改成红色', { tag: 'textarea', role: 'textbox' }), true);
  assert.equal(fitsNamedKind('把搜索框的边框改成红色', button), false);
  // No kind said: no restriction.
  assert.equal(fitsNamedKind('把搜索一下改成蓝色', button), true);
  assert.equal(fitsNamedKind('把搜索一下改成蓝色', heading), true);
});

test('the edit is applied only to the one element it names, and only when that is the kind of thing that was said', async () => {
  const asked: Array<Record<string, unknown>> = [];
  const page =
    (elements: Array<Record<string, unknown>>, truncated = false) =>
    async (args: Record<string, unknown>) => {
      asked.push(args);
      return { text: JSON.stringify({ elements, truncated }) };
    };
  const styles = { 'background-color': '#0000ff' };
  const button = { ref: 'doc:3', tag: 'button', role: 'button', name: '应用标题' };
  const heading = { ref: 'doc:1', tag: 'h1', role: 'heading', name: '从想法出发。' };

  // The real call: the quick model took the button whose label is the words that were said.
  assert.equal(
    await locateQuickEdit(
      { selector: 'button', containing: '应用标题', styles },
      '帮我把应用标题的背景改为蓝色',
      undefined,
      page([button]),
    ),
    undefined,
  );
  assert.deepEqual(asked.at(-1), { selector: 'button', text: '应用标题', limit: 8 });
  assert.deepEqual(
    await locateQuickEdit(
      { selector: 'h1#headline', styles },
      '帮我把应用标题的背景改为蓝色',
      undefined,
      page([heading]),
    ),
    heading,
  );
  // One element, or the one that nth names; never a guess among several.
  assert.equal(
    await locateQuickEdit(
      { selector: 'button', styles },
      '把按钮改成蓝色',
      undefined,
      page([button, { ...button, ref: 'doc:4' }]),
    ),
    undefined,
  );
  assert.deepEqual(
    await locateQuickEdit(
      { selector: 'button', nth: 2, styles },
      '把第二个按钮改成蓝色',
      undefined,
      page([button, { ...button, ref: 'doc:4' }]),
    ),
    { ...button, ref: 'doc:4' },
  );
  assert.deepEqual(asked.at(-1), { selector: 'button', limit: 8 });
  assert.equal(
    await locateQuickEdit(
      { selector: 'button', nth: 3, styles },
      '把第三个按钮改成蓝色',
      undefined,
      page([button]),
    ),
    undefined,
  );
  assert.equal(
    await locateQuickEdit({ selector: '#gone', styles }, '把按钮改成蓝色', undefined, page([])),
    undefined,
  );
  assert.equal(
    await locateQuickEdit(
      { selector: 'button', styles },
      '把按钮改成蓝色',
      undefined,
      async () => ({ text: '页面尚未就绪', isError: true }),
    ),
    undefined,
  );
  // The pointed element is not looked up again, and is held to the same rule.
  const before = asked.length;
  const pointed = { ref: 'doc:7', tag: 'a', role: 'link', name: '帮助' };
  assert.deepEqual(
    await locateQuickEdit({ ref: 'doc:7', styles }, '把这个改成红色', pointed, page([])),
    pointed,
  );
  assert.equal(
    await locateQuickEdit({ ref: 'doc:7', styles }, '把这个标题改成红色', pointed, page([])),
    undefined,
  );
  assert.equal(asked.length, before);
});

test('the agent is refused a control that only carries the word for what was named, and nothing else is held back', async () => {
  const asked: Array<Record<string, unknown>> = [];
  const page =
    (elements: Array<Record<string, unknown>>) => async (args: Record<string, unknown>) => {
      asked.push(args);
      return { text: JSON.stringify({ elements, truncated: false }) };
    };
  const styles = { 'background-color': '#1e66f5' };
  const button = {
    ref: 'doc:3',
    tag: 'button',
    role: 'button',
    name: '应用标题',
    text: '应用标题',
  };

  // Sonnet at low effort, replaying the real sentence: the button whose label is the words.
  const refusal = await refuseMislabelled(
    'Hello,我声音呢 帮我把应用标题的背景改为蓝色',
    { selector: 'button', containing: '应用标题', styles },
    page([button]),
  );
  assert.match(refusal!, /未执行/);
  assert.match(refusal!, /「标题」/);
  assert.match(refusal!, /按钮/);
  assert.deepEqual(asked.at(-1), { selector: 'button', text: '应用标题', limit: 8 });

  const allowed = async (
    request: string,
    args: Record<string, unknown>,
    elements: Array<Record<string, unknown>>,
  ) => assert.equal(await refuseMislabelled(request, args, page(elements)), undefined, request);
  // The title itself.
  await allowed('帮我把应用标题的背景改为蓝色', { selector: 'h1#headline', styles }, [
    { ref: 'doc:1', tag: 'h1', role: 'heading', name: '从想法出发。' },
  ]);
  // The button was named as a button.
  await allowed(
    '把「应用标题」按钮改成蓝色',
    { selector: 'button', containing: '应用标题', styles },
    [button],
  );
  // A title that is a link is still the title: its words do not say 标题.
  await allowed('把第一个结果的标题改成红色', { selector: 'h3 a', nth: 1, styles }, [
    { ref: 'doc:5', tag: 'a', role: 'link', name: '今天的天气与出行建议' },
  ]);
  // Several matches, none, or a failed read: the tool itself answers those.
  await allowed('把应用标题的背景改为蓝色', { selector: 'button', styles }, [
    button,
    { ...button, ref: 'doc:4' },
  ]);
  await allowed('把应用标题的背景改为蓝色', { selector: '.absent', styles }, []);
  assert.equal(
    await refuseMislabelled(
      '把应用标题的背景改为蓝色',
      { selector: 'button', styles },
      async () => ({ text: '页面尚未就绪', isError: true }),
    ),
    undefined,
  );

  // No page read at all when the words name no kind, for an insertion, or for an edit by ref.
  const before = asked.length;
  await allowed('把搜索一下改成蓝色', { selector: 'button', containing: '搜索一下', styles }, [
    button,
  ]);
  await allowed('把应用标题的背景改为蓝色', { ref: 'doc:3', styles }, [button]);
  await allowed('在标题下面加一个按钮', { selector: 'h1', insert: { node: { tag: 'button' } } }, [
    button,
  ]);
  assert.equal(asked.length, before);
});
