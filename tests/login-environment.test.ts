import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginProxy, proxySettings } from '../src/main/login-environment';

const MARK = '__ATHENA_LOGIN_ENVIRONMENT__';
const printed = (lines: string[]) => ['welcome back', MARK, ...lines, MARK, 'bye'].join('\n');

test('an app started from the Dock takes its proxy settings from the login shell', async () => {
  const calls: { shell: string; args: string[] }[] = [];
  const found = await loginProxy({
    env: { HOME: '/Users/someone', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
    platform: 'darwin',
    run: async (shell, args) => {
      calls.push({ shell, args });
      return printed([
        'PATH=/opt/tools/bin:/usr/bin',
        'HTTPS_PROXY=http://127.0.0.1:8080',
        'all_proxy=socks5://127.0.0.1:1080',
        'NO_PROXY=localhost,127.0.0.1,.internal',
        'SECRET_TOKEN=not-for-anyone',
      ]);
    },
  });
  // Only the proxy settings: the rest of the shell's environment is not taken over.
  assert.deepEqual(found, {
    HTTPS_PROXY: 'http://127.0.0.1:8080',
    all_proxy: 'socks5://127.0.0.1:1080',
    NO_PROXY: 'localhost,127.0.0.1,.internal',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].shell, '/bin/zsh');
  assert.equal(calls[0].args[0], '-ilc');
});

test('an environment that already names a proxy is left as it is, and the shell is not asked', async () => {
  let asked = 0;
  const run = async () => {
    asked += 1;
    return printed(['HTTPS_PROXY=http://127.0.0.1:9999']);
  };
  for (const env of [
    { SHELL: '/bin/zsh', https_proxy: 'http://127.0.0.1:8080' },
    { SHELL: '/bin/zsh', ALL_PROXY: 'socks5://127.0.0.1:1080' },
  ])
    assert.deepEqual(await loginProxy({ env, platform: 'darwin', run }), {});
  assert.equal(asked, 0);
  // A list of hosts to reach directly is not a proxy.
  assert.deepEqual(await loginProxy({ env: { SHELL: '/bin/zsh', NO_PROXY: 'localhost' }, platform: 'darwin', run }), {
    HTTPS_PROXY: 'http://127.0.0.1:9999',
  });
  assert.equal(asked, 1);
});

test('a shell that fails, is unknown or prints nothing usable changes nothing', async () => {
  const env = { SHELL: '/bin/zsh' };
  assert.deepEqual(
    await loginProxy({
      env,
      platform: 'darwin',
      run: async () => {
        throw new Error('no shell');
      },
    }),
    {},
  );
  assert.deepEqual(await loginProxy({ env, platform: 'darwin', run: async () => '' }), {});
  assert.deepEqual(await loginProxy({ env, platform: 'win32', run: async () => printed(['HTTPS_PROXY=http://127.0.0.1:1']) }), {});
  let asked = 0;
  const run = async () => {
    asked += 1;
    return '';
  };
  for (const shell of ['/bin/tcsh', 'zsh', '/bin/zsh -c id', '/tmp/evil;zsh'])
    assert.deepEqual(await loginProxy({ env: { SHELL: shell }, platform: 'darwin', run }), {});
  assert.equal(asked, 0);
});

test('only what is between the marks counts, and a setting that is not an address is dropped', () => {
  assert.deepEqual(
    proxySettings(
      [
        'HTTPS_PROXY=http://outside.example:1',
        MARK,
        'HTTP_PROXY=http://127.0.0.1:8080',
        'HTTPS_PROXY=not an address',
        'ALL_PROXY=file:///etc/passwd',
        'http_proxy=',
        'NO_PROXY=a,b',
        '=http://127.0.0.1:1',
        MARK,
        'ALL_PROXY=http://after.example:1',
      ].join('\n'),
    ),
    { HTTP_PROXY: 'http://127.0.0.1:8080', NO_PROXY: 'a,b' },
  );
});
