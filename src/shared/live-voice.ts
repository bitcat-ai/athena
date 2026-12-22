export interface LiveVoiceConfig {
  configured: boolean;
  active: boolean;
}

export interface LiveVoiceConnection {
  sessionId: string;
  sdp: string;
}

export interface VoiceTranscript {
  role: 'user' | 'assistant';
  text: string;
  startMs: number;
  endMs: number;
}

export const LIVE_VOICE_MODEL = 'gpt-live-1.1';
export const LIVE_PAGE_MODEL = 'gpt-live-1.2';

/**
 * The name of the open page as the voice assistant may say it when greeted, or nothing when the
 * page has no name worth saying.
 *
 * A title is written by the page, and this one goes into the assistant's instructions: quotes,
 * brackets, colons and line breaks are taken out and the length is capped, so that a title cannot
 * close the quotation it sits in, start a heading or carry a paragraph of its own. A page without a title is listed
 * under its address, which is neither sent to the voice service nor read aloud.
 */
export function voicePageName(title: string | undefined): string | undefined {
  const raw = (title ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw || raw === '新标签页' || raw === 'about:blank') return;
  // "Orders - Console": the part before the separator is the page, the rest is the site.
  const first = (raw.split(/\s+[-|·–—]\s+/)[0] ?? '').trim() || raw;
  const address = /:\/\/|^(?:\d{1,3}\.){3}\d{1,3}|^localhost\b|^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:\/\S*)?$/i;
  if (address.test(first)) return;
  const name = first
    .replace(/[「」『』《》〈〉【】“”‘’"'`<>{}\[\]\\:：]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!/[\p{L}\p{N}]/u.test(name)) return;
  return [...name].slice(0, 24).join('').trim() || undefined;
}

/**
 * The call as sentences. Speech arrives a syllable at a time and both speakers can overlap, so
 * fragments of one speaker are joined across pauses under 0.8 s. What was said after `afterMs`
 * is the new request; the rest is what has already been dealt with.
 */
export function voiceContext(fragments: VoiceTranscript[], afterMs: number, limit = 24): string {
  const turns: Array<{ role: string; fresh: boolean; text: string; startMs: number; endMs: number }> =
    [];
  const latest = new Map<string, (typeof turns)[number]>();
  for (const item of [...fragments].sort((a, b) => a.startMs - b.startMs)) {
    const fresh = item.endMs > afterMs;
    const previous = latest.get(item.role);
    if (previous && previous.fresh === fresh && item.startMs <= previous.endMs + 800) {
      previous.text += item.text;
      previous.endMs = Math.max(previous.endMs, item.endMs);
    } else {
      const turn = { role: item.role, fresh, text: item.text, startMs: item.startMs, endMs: item.endMs };
      turns.push(turn);
      latest.set(item.role, turn);
    }
  }
  return turns
    .slice(-limit)
    .map(
      (turn) =>
        `${turn.role === 'user' ? '用户' : '语音助手'}（${turn.fresh ? '本次新增' : '之前，已处理'}）：${turn.text.trim()}`,
    )
    .join('\n');
}
