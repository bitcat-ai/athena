import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSelectedAppearance,
  recentLocalPreviews,
  selectedLayout,
} from '../src/main/selected-layout';
import type { ChatMessage } from '../src/shared/types';

const first = { token: '[ele1]', ref: 'one', tag: 'h1', name: 'Heading' };
const second = { token: '[ele2]', ref: 'two', tag: 'p', name: 'Subtitle' };
test('only an explicit arrangement of the attached selections can run without a model', () => {
  assert.equal(selectedLayout('[ele1] 它和副标题，改为左右布局', [first], 9)?.direction, 'row');
  assert.deepEqual(selectedLayout('请将 [ele2] 与 [ele1] 改成上下排列。', [first, second], 7), {
    ref: 'two',
    otherRef: 'one',
    direction: 'column',
    revision: 7,
  });
  for (const request of [
    '[ele1] 不要和副标题改成左右布局',
    '[ele1] 和副标题改为左右布局，保存源码',
    '为什么 [ele1] 和副标题是左右布局？',
    '假如 [ele1] 和副标题改为左右布局',
    '[ele2] 和副标题改为左右布局',
  ])
    assert.equal(selectedLayout(request, [first], 1), undefined, request);
  assert.equal(
    selectedLayout('[ele1] 和副标题改为左右布局', [{ ...first, edit: { text: '另一个操作' } }], 1),
    undefined,
  );
  assert.ok(isSelectedAppearance('[ele1] 把字体改小一点'));
  assert.ok(!isSelectedAppearance('[ele1] 按项目规范修改字体并保存源码'));
});

test('a quick edit the host made is told to the agent by what it changed, not by the whole element', () => {
  const messages = [
    { id: 'u0', role: 'user', text: '先看看这个页面', createdAt: 1, status: 'done' },
    { id: 'a0', role: 'assistant', text: '看过了。', createdAt: 2, status: 'done' },
    {
      id: 'u1',
      role: 'user',
      text: '把搜索一下那个按钮改成蓝绿渐变',
      createdAt: 3,
      status: 'done',
    },
    {
      id: 'a1',
      role: 'assistant',
      text: '做好了。',
      createdAt: 4,
      status: 'done',
      localPreview: true,
      tools: [
        {
          id: 'a1:quick:edit',
          name: 'workbench_browser_edit',
          status: 'done',
          input: {
            selector: '#search-submit',
            styles: { 'background-image': 'linear-gradient(90deg, #2f7bff, #19c9a3)' },
          },
          output: JSON.stringify({
            editId: 'doc:edit:1',
            element: { name: '搜索一下', computed: { color: 'x'.repeat(4000) } },
          }),
        },
      ],
    },
  ] as ChatMessage[];
  const context = recentLocalPreviews(messages);
  assert.match(context, /^<recent_local_previews>/);
  const [preview] = JSON.parse(context.split('\n')[2]);
  assert.equal(preview.request, '把搜索一下那个按钮改成蓝绿渐变');
  assert.equal(preview.result, '做好了。');
  assert.deepEqual(JSON.parse(preview.receipt), {
    localPreview: true,
    edit: {
      selector: '#search-submit',
      styles: { 'background-image': 'linear-gradient(90deg, #2f7bff, #19c9a3)' },
    },
    editId: 'doc:edit:1',
  });
  assert.ok(context.length < 700, String(context.length));
});
