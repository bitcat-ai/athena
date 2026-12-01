import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recentPageTrouble } from '../src/shared/page-trouble';

const now = 1_000_000;
const thrown = (ago: number, text: string, kind = 'exception') => ({ time: now - ago * 1000, kind, text });

test('what the page threw lately is handed over once, with how often and how long ago', () => {
  const lines = recentPageTrouble(
    [
      thrown(40, 'Error: 页面上没有 id 为 heading 的元素\n    at element (http://127.0.0.1:5000/:340:27)\n    at HTMLFormElement.applyTitle (http://127.0.0.1:5000/:345:25)'),
      thrown(12, 'Error: 页面上没有 id 为 heading 的元素\n    at element (http://127.0.0.1:5000/:340:27)'),
      thrown(5, 'save failed http://example.com/api/save 500', 'console.error'),
    ],
    now,
  );
  assert.deepEqual(lines, [
    '12 秒前，脚本异常（共 2 次）：Error: 页面上没有 id 为 heading 的元素',
    '5 秒前，控制台错误：save failed 500',
  ]);
  // Nothing of the stack and no address: neither says anything to someone who is listening.
  assert.doesNotMatch(lines.join('\n'), /127\.0\.0\.1|applyTitle|example\.com/);
});

test('ordinary logging, old errors and empty messages are left out, and the list is short', () => {
  assert.deepEqual(
    recentPageTrouble(
      [
        thrown(10, 'loaded', 'console.log'),
        thrown(10, 'deprecated', 'console.warning'),
        thrown(10, 'navigated', 'navigation'),
        thrown(121, 'Error: long ago'),
        thrown(-5, 'Error: from the future'),
        thrown(3, '\n    at somewhere'),
      ],
      now,
    ),
    [],
  );
  const many = Array.from({ length: 9 }, (_, index) => thrown(90 - index * 10, `Error: number ${index}`));
  const lines = recentPageTrouble(many, now);
  assert.equal(lines.length, 5);
  // The newest are kept, newest last.
  assert.match(lines.at(-1)!, /^10 秒前，脚本异常：Error: number 8$/);
  assert.match(lines[0], /number 4$/);
  assert.equal(recentPageTrouble([thrown(1, 'x'.repeat(900))], now)[0].length < 280, true);
});
