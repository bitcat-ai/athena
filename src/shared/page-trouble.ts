/** One line of what the browser noted about a page: a console message or an uncaught exception. */
export interface PageDiagnostic {
  time: number;
  kind: string;
  text: string;
}

/**
 * What went wrong on the page lately, for a spoken turn: uncaught exceptions and console errors
 * of the last two minutes, each once with a count, newest last.
 *
 * On a call the person says "this button does nothing" once and waits. The reason is usually an
 * error the page's own script threw when they pressed it, and the browser has already noted it.
 * Handed over with the request, it is there before the agent thinks of asking for it. Only the
 * message is kept: addresses and stack lines say nothing to someone who is listening.
 */
export function recentPageTrouble(
  entries: PageDiagnostic[],
  now: number,
  windowMs = 120_000,
  limit = 5,
): string[] {
  const seen = new Map<string, { count: number; time: number; kind: string }>();
  for (const entry of entries) {
    if (entry.kind !== 'exception' && entry.kind !== 'console.error') continue;
    if (entry.time > now || now - entry.time > windowMs) continue;
    const message = (entry.text.split('\n')[0] ?? '')
      .replace(/\bhttps?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240);
    if (!message) continue;
    const known = seen.get(message);
    if (known) {
      known.count += 1;
      known.time = Math.max(known.time, entry.time);
    } else seen.set(message, { count: 1, time: entry.time, kind: entry.kind });
  }
  return [...seen.entries()]
    .sort((a, b) => a[1].time - b[1].time)
    .slice(-limit)
    .map(([message, item]) => {
      const seconds = Math.max(0, Math.round((now - item.time) / 1000));
      const kind = item.kind === 'exception' ? '脚本异常' : '控制台错误';
      return `${seconds} 秒前，${kind}${item.count > 1 ? `（共 ${item.count} 次）` : ''}：${message}`;
    });
}
