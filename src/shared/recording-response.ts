import type { RecordedStep } from './types';

/** One line on what a click caused, as far as the browser saw. */
export function clickResponse(response: NonNullable<RecordedStep['response']>): string {
  const seen: string[] = [];
  if (response.navigated) seen.push('页面换了地址');
  // Said as what happened in that moment, not as what the click caused: a page may be calling its server anyway.
  if (response.requests) seen.push(`其间页面发出 ${response.requests} 个请求`);
  if (response.changes) seen.push('页面内容有变化');
  if (seen.length) return seen.join('，');
  // Without the page's own count, only what the browser saw from outside can be said.
  return response.changes === undefined ? '没有请求，页面没有跳转' : '页面没有反应';
}

/** A click that visibly did nothing: no request, no new address, no change, no download. */
export const silentClick = (step: RecordedStep) =>
  step.kind === 'click' &&
  !!step.response &&
  !step.response.navigated &&
  !step.response.requests &&
  !step.response.changes &&
  !step.outcome;
