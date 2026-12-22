import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown01Icon,
  ArrowShrink01Icon,
  ArrowUp02Icon,
  Key01Icon,
  XIcon,
  MessageSquareIcon,
  StopIcon,
} from '@hugeicons-pro/core-stroke-rounded';
import { Input } from '@heroui/react';
import type { ApprovalRequest, ChatMessage } from '../shared/types';
import { replyText, type GlyphKind } from '../shared/phase';
import portrait from './assets/brand/athena-profile.png';
import { PhaseGlyph } from './PhaseGlyph';
import { ActionButton, Icon } from './ui';

interface LiveTextProps {
  messages: ChatMessage[];
  draft: string;
  ready: boolean;
  busy: boolean;
  phase?: { text: string; glyph: GlyphKind };
  handoff?: ApprovalRequest;
  onFill(account: string, password: string): Promise<boolean>;
  onCheck(): void;
  renderReply(text: string): ReactNode;
  onDraft(text: string): void;
  onSend(): void;
  onStop(): void;
  onExit(): void;
}

export function LiveTextBar({
  messages,
  draft,
  ready,
  busy,
  phase,
  handoff,
  onFill,
  onCheck,
  renderReply,
  onDraft,
  onSend,
  onStop,
  onExit,
}: LiveTextProps) {
  const last = messages.at(-1);
  const latest = last?.role === 'assistant' ? last : undefined;
  const answer = latest && (latest.failure || replyText(latest));
  const [hidden, setHidden] = useState(latest?.id);
  const [history, setHistory] = useState(false);
  const [formId, setFormId] = useState<string>();
  const [filling, setFilling] = useState(false);
  const form = handoff && handoff.id === formId ? handoff.loginForm : undefined;
  const expanded =
    Boolean(form) || (!handoff && (history || (latest?.id !== hidden && Boolean(answer))));
  const input = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const canSend = !filling && (handoff || (ready && !busy)) && Boolean(draft.trim());

  // Only focus on explicit entry, never when a verification handoff finishes.
  useLayoutEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);

  const collapse = () => {
    setFormId(undefined);
    setHidden(handoff ? undefined : latest?.id);
    setHistory(false);
  };
  useEffect(() => {
    if (!expanded) return;
    const outside = (event: PointerEvent) => {
      if (!bar.current?.contains(event.target as Node)) collapse();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [expanded, latest?.id, handoff]);

  useLayoutEffect(() => {
    following.current = true;
  }, [expanded, history, latest?.id]);
  useLayoutEffect(() => {
    const node = log.current;
    if (node && following.current && (history || latest?.status === 'streaming'))
      node.scrollTop = node.scrollHeight;
  }, [expanded, history, latest?.id, latest?.status, answer]);

  const status = handoff
    ? handoff.loginForm?.empty
      ? '待填写登录信息'
      : handoff.loginCheck === 'watching'
        ? '登录后自动核对'
        : '请核对网页'
    : (phase?.text ?? (busy ? '另一任务进行中' : ready ? '发送时附网页画面' : '等待网页就绪'));

  return (
    <div
      ref={bar}
      className="live-text-bar"
      role="region"
      aria-label="Live 打字"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Escape')
          return;
        event.preventDefault();
        if (form || history || (expanded && event.target !== input.current)) {
          collapse();
          input.current?.focus();
        } else onExit();
      }}
    >
      <div className="live-text-row">
        <div className="live-bar-identity">
          <img className="live-text-portrait" alt="" src={portrait} draggable={false} />
          <div className="live-bar-name">
            <strong>Athena Live</strong>
            <span className="live-status" data-connected={ready && !handoff && !busy}>
              {phase ? (
                <PhaseGlyph kind={phase.glyph} still={Boolean(handoff)} />
              ) : (
                <i aria-hidden />
              )}
              <span role="status" title={status}>
                {status}
              </span>
            </span>
          </div>
        </div>
        <div className="live-text-field">
          <div className="live-text-stack">
            {form ? (
              <form
                key={formId}
                className="live-text-response live-login-form"
                aria-label="在本机填写登录信息"
                autoComplete="off"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (filling) return;
                  const fields = new FormData(event.currentTarget);
                  setFilling(true);
                  try {
                    if (
                      await onFill(
                        String(fields.get('account') ?? ''),
                        String(fields.get('password') ?? ''),
                      )
                    )
                      collapse();
                  } finally {
                    setFilling(false);
                  }
                }}
              >
                <header>
                  <strong>填写到 {form.origin}</strong>
                  <ActionButton
                    isIconOnly
                    type="button"
                    aria-label="关闭登录填写"
                    onPress={() => {
                      collapse();
                      input.current?.focus();
                    }}
                  >
                    <Icon icon={XIcon} size={16} />
                  </ActionButton>
                </header>
                <div className="live-login-fields">
                  <Input
                    name="account"
                    placeholder="账号或手机号"
                    aria-label="账号或手机号"
                    autoComplete="off"
                    autoFocus
                    maxLength={512}
                  />
                  <Input
                    name="password"
                    type="password"
                    aria-label="登录密码"
                    placeholder="登录密码"
                    required
                    autoComplete="off"
                    maxLength={4096}
                  />
                  <ActionButton type="submit" variant="primary" size="md" isDisabled={filling}>
                    {filling ? '正在填写' : '填入并继续'}
                  </ActionButton>
                </div>
                <p>仅在本机填入当前网页，不保存密码。Athena 会核对页面并继续任务。</p>
              </form>
            ) : (
              expanded && (
                <section
                  className="live-text-response"
                  data-history={history}
                  aria-label={history ? '当前对话' : '最新回复'}
                >
                  <header>
                    {history && <strong>当前对话</strong>}
                    <ActionButton
                      isIconOnly
                      aria-label="收起回复"
                      onPress={() => {
                        collapse();
                        input.current?.focus();
                      }}
                    >
                      <Icon icon={ArrowDown01Icon} size={17} />
                    </ActionButton>
                  </header>
                  <div
                    className="live-text-log"
                    ref={log}
                    tabIndex={0}
                    role="log"
                    aria-label="消息"
                    aria-live={history ? 'off' : 'polite'}
                    onScroll={({ currentTarget: node }) => {
                      following.current =
                        node.scrollHeight - node.scrollTop - node.clientHeight < 24;
                    }}
                  >
                    {(history ? messages : latest ? [latest] : []).map((message) => {
                      if (message.role === 'user') {
                        const text = message.displayText ?? message.text;
                        return (
                          <p className="live-text-question" key={message.id}>
                            {text || '附件'}
                          </p>
                        );
                      }
                      const text = message.failure || replyText(message);
                      return text ? (
                        <div
                          key={message.id}
                          className="live-text-reply markdown"
                          data-error={!!message.failure}
                        >
                          {message.failure ? text : renderReply(text)}
                        </div>
                      ) : null;
                    })}
                  </div>
                </section>
              )
            )}
            <div className="live-text-compose">
              <textarea
                rows={1}
                ref={input}
                aria-label="Live 打字输入"
                placeholder={
                  handoff
                    ? '补充指令，或告诉 Athena 下一步怎么做…'
                    : '让 Athena 查看或操作当前网页…'
                }
                maxLength={20000}
                value={draft}
                onChange={(event) => onDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229 ||
                    event.key !== 'Enter' ||
                    event.shiftKey
                  )
                    return;
                  event.preventDefault();
                  if (canSend && !event.repeat) onSend();
                }}
              />
              {handoff?.loginForm && (
                <ActionButton
                  variant="secondary"
                  size="md"
                  className="live-login-trigger"
                  aria-label="填写账号"
                  aria-expanded={Boolean(form)}
                  isDisabled={filling}
                  onPress={() => (form ? collapse() : setFormId(handoff.id))}
                >
                  <Icon icon={Key01Icon} size={16} />
                  填写账号
                </ActionButton>
              )}
              {phase && (
                <ActionButton
                  isIconOnly
                  size="md"
                  variant={handoff ? 'ghost' : 'primary'}
                  aria-label="停止任务"
                  onPress={onStop}
                >
                  <Icon icon={StopIcon} size={16} />
                </ActionButton>
              )}
              {(!phase || handoff) && (
                <ActionButton
                  isIconOnly
                  size="md"
                  variant="primary"
                  aria-label="发送指令"
                  isDisabled={!canSend}
                  onPress={() => {
                    input.current?.focus();
                    onSend();
                  }}
                >
                  <Icon icon={ArrowUp02Icon} size={20} />
                </ActionButton>
              )}
            </div>
          </div>
        </div>
        <div className="live-text-actions">
          {handoff ? (
            <ActionButton
              size="md"
              variant="secondary"
              isDisabled={filling}
              aria-label="核对页面"
              title={handoff.detail}
              onPress={onCheck}
            >
              核对页面
            </ActionButton>
          ) : (
            <ActionButton
              size="md"
              variant={history ? 'secondary' : 'ghost'}
              isDisabled={!messages.length}
              aria-label="查看对话"
              aria-expanded={history}
              onPress={() => (history ? collapse() : setHistory(true))}
            >
              <Icon icon={MessageSquareIcon} size={17} />
              <span>对话</span>
            </ActionButton>
          )}
          <ActionButton
            size="md"
            onPress={onExit}
            aria-label="退出 Live 打字"
            title={phase ? '返回工作区，任务继续' : '返回工作区'}
          >
            <Icon icon={ArrowShrink01Icon} size={17} />
            <span>退出</span>
          </ActionButton>
        </div>
      </div>
    </div>
  );
}
