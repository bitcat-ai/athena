import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskLoginFields, readBrowserLogin } from '../src/main/browser-login';

const tab = { tabId: 'visible', url: 'https://demo.example/login' };

test('a labelled test login binds to the requested website and leaves only masked text', () => {
  const instruction = [
    '请帮我登录，测试地址：https://example.org/#/auth/login',
    '测试账号：',
    '类型: 测试',
    '账号：fixture-account',
    '密码：fixture!@#$%+',
  ].join('\n');
  const { text, login } = readBrowserLogin(instruction, tab);
  assert.equal(login?.origin, 'https://example.org');
  assert.equal(login?.account, 'fixture-account');
  assert.equal(login?.password, 'fixture!@#$%+');
  assert.doesNotMatch(text, /fixture/);
  assert.equal(maskLoginFields(instruction), text);
  assert.equal(readBrowserLogin(text, tab).login, undefined, 'history cannot supply another login');
});

test('credentials on the current page support quoted spaces, Unicode and a password-only step', () => {
  const input = readBrowserLogin('登录当前页，账号=test@example.org，密码：“有空格 abc!”', tab);
  assert.deepEqual(input.login, {
    origin: 'https://demo.example',
    tabId: 'visible',
    account: 'test@example.org',
    password: '有空格 abc!',
  });
  assert.doesNotMatch(input.text, /有空格|abc!|test@example/);
  assert.equal(readBrowserLogin('请填入密码：fixture-only', tab).login?.password, 'fixture-only');
  assert.equal(readBrowserLogin('帮我看看为什么无法输入密码', tab).login, undefined);
  assert.equal(readBrowserLogin('登录验证码：123456', tab).login, undefined);
});

test('no credential routing to an ambiguous or insecure destination', () => {
  for (const target of ['', 'http://example.org', 'https://a.example https://b.example']) {
    assert.throws(() => readBrowserLogin('登录 ' + target + '\n账号：fixture\n密码：dummy'));
  }
  assert.throws(() => readBrowserLogin('登录\n账号：one\n账号：two\n密码：dummy', tab));
});
