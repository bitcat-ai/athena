/** Only the desktop send handler can create this. It never goes into tool arguments or history. */
export interface BrowserLogin {
  origin: string;
  tabId?: string;
  account?: string;
  password: string;
}

const passwordField =
  /(?:登录密码|密码|口令|\bpassword|\bpasswd|\bpwd)[ \t]*(?:[:：=]|是(?!否|什么|怎么|如何)|为(?!什么))[ \t]*("[^"\r\n]+"|'[^'\r\n]+'|“[^”\r\n]+”|[^\r\n，。；\s]+)/gi;
const accountField =
  /(?:账号|帐号|用户名|账户|手机号|邮箱|\busername|\baccount|\bemail)[ \t]*(?:[:：=]|是|为)[ \t]*([^\s，。；,;]+)/gi;
const unquote = (s: string) => s.replace(/^(?:"(.*)"|'(.*)'|“(.*)”)$/, '$1$2$3');

export function maskLoginFields(text: string) {
  if (!text.match(passwordField)) return text;
  return text.replace(passwordField, '密码：[已隐藏]').replace(accountField, '账号：[已隐藏]');
}

export function loginOrigin(link: string | undefined) {
  const url = link && URL.parse(link);
  if (!url || url.username || url.password) return;
  if (url.protocol === 'https:' ||
      (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    return url.origin;
}

export function readBrowserLogin(
  text: string,
  visible?: { url: string; tabId: string },
): { text: string; login?: BrowserLogin } {
  const passwords = [...text.matchAll(passwordField)];
  if (!passwords.length) return { text };
  const accounts = [...text.replace(passwordField, '').matchAll(accountField)];
  const masked = maskLoginFields(text);
  if (
    !accounts.length &&
    !/登录|登陆|填入|填写|输入|^\s*(?:密码|口令|password)\s*[:：=]|\b(?:sign|log)\s*in\b/i.test(
      text,
    )
  )
    return { text: masked };
  if (passwords.length !== 1 || accounts.length > 1)
    throw new Error('本次有多组登录信息，请指定要使用的一组');
  const password = unquote(passwords[0][1]);
  const account = accounts.length ? unquote(accounts[0][1]) : undefined;
  if (!password || password === '[已隐藏]') return { text: masked };
  const links = masked.match(/https?:\/\/[^\s，。；、<>“”"'）)]+/gi) ?? [];
  const targets = links.length ? links : [visible?.url];
  const origins = new Set<string>();
  for (const link of targets) {
    const origin = loginOrigin(link);
    if (!origin) throw new Error('请打开目标登录页或指定它的 HTTPS 地址');
    origins.add(origin);
  }
  if (origins.size !== 1) throw new Error('请指定这组登录信息要使用的网站');
  const [origin] = origins;
  return {
    text: masked,
    login: { origin, tabId: links.length ? undefined : visible?.tabId, account, password },
  };
}

// Mask exact field echoes before evidence is recorded. Keep short names out of opaque refs.
export function maskLoginEchoes(text: string, login?: BrowserLogin): string {
  if (!login) return text;
  for (const value of [login.password, login.account]) {
    if (!value) continue;
    text = text.replaceAll(value, (match, at) => {
      if (
        value.length < 5 &&
        /[a-zA-Z0-9_-]/.test((text[at - 1] ?? '') + (text[at + match.length] ?? ''))
      )
        return match;
      return '[hidden]';
    });
  }
  return text;
}
