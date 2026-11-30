import { spawn } from 'node:child_process';

const PROXY = /^(?:https?_proxy|all_proxy|no_proxy)$/i;
const MARK = '__ATHENA_LOGIN_ENVIRONMENT__';
/** Shells that take `-ilc command`; any other is left alone. */
const SHELL = /^\/(?:[\w.-]+\/)*(?:zsh|bash|sh|dash|ksh|fish)$/;

type Run = (shell: string, args: string[]) => Promise<string>;

/** The proxy settings in what a shell printed between the two marks, checked one by one. */
export function proxySettings(output: string): Record<string, string> {
  const [, body] = output.split(MARK);
  const found: Record<string, string> = {};
  for (const line of (body ?? '').split('\n')) {
    const at = line.indexOf('=');
    const key = line.slice(0, at);
    const value = line.slice(at + 1).trim();
    if (at < 1 || !PROXY.test(key) || !value || /[\u0000-\u001f\u007f]/.test(value)) continue;
    if (/^no_proxy$/i.test(key)) {
      if (value.length <= 2000) found[key] = value;
      continue;
    }
    try {
      if (value.length <= 500 && /^(?:https?|socks[45]?h?|socks4a):$/.test(new URL(value).protocol))
        found[key] = value;
    } catch {
      // Not an address: an agent handed this would fail in a way that is harder to read.
    }
  }
  return found;
}

const run: Run = (shell, args) =>
  new Promise((resolve, reject) => {
    // No terminal and no input: a shell that waits for either is not waited for.
    const child = spawn(shell, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (output.length < 1_000_000) output += chunk;
    });
    child.on('error', reject);
    child.on('close', () => resolve(output));
  });

/**
 * The proxy settings of the person's login shell, for an app that was not started from one.
 *
 * A terminal passes its environment on to what it starts; the Dock and the Finder do not. An
 * agent's command-line tool started by Athena then connects directly, which some networks and
 * services refuse outright, and the turn ends at once with no reply. Only the proxy settings are
 * taken: everything else stays as the system gave it. An environment that already names a proxy
 * is left as it is.
 */
export async function loginProxy(
  options: { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; run?: Run } = {},
): Promise<Record<string, string>> {
  const env = options.env ?? process.env;
  if ((options.platform ?? process.platform) === 'win32') return {};
  if (Object.keys(env).some((key) => PROXY.test(key) && !/^no_proxy$/i.test(key) && env[key]))
    return {};
  const shell = env.SHELL ?? '/bin/zsh';
  if (!SHELL.test(shell)) return {};
  try {
    return proxySettings(
      await (options.run ?? run)(shell, [
        '-ilc',
        `printf '%s\\n' ${MARK}; /usr/bin/env; printf '%s\\n' ${MARK}`,
      ]),
    );
  } catch {
    return {};
  }
}
