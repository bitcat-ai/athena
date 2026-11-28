import {
  BookOpen01Icon,
  CodeIcon,
  Database01Icon,
  File01Icon,
  PlugSocketIcon,
} from '@hugeicons-pro/core-stroke-rounded';
import { deliveryStages } from '../shared/delivery';
import { toolIntegration } from '../shared/tool-integrations';
import type { ChatMessage } from '../shared/types';
import { Icon } from './ui';
import './integration-activity.css';

/** How each kind of call is named and marked; what it did comes from the call itself. */
const kinds = {
  skill: { label: 'Skill', icon: BookOpen01Icon, running: '正在读取', done: '已读取' },
  mcp: { label: 'MCP', icon: PlugSocketIcon, running: '正在调用', done: '已返回' },
  knowledge: { label: '知识库', icon: Database01Icon, running: '正在查阅', done: '已返回' },
  code: { label: '代码仓库', icon: CodeIcon, running: '正在执行', done: '已完成' },
  // The documents the person is asked to agree to; one sent back by the host says so.
  delivery: { label: '交付流程', icon: File01Icon, running: '正在整理', done: '已展示' },
} as const;

export function IntegrationActivity({ message }: { message: ChatMessage }) {
  const calls = (message.tools ?? []).flatMap((tool) => {
    const integration = toolIntegration(tool);
    return integration ? [{ tool, integration }] : [];
  });
  if (!calls.length) return null;
  return (
    <div className="integration-activity" aria-label="Skill 与 MCP 调用">
      {calls.map(({ tool, integration: item }) => {
        const state =
          tool.status === 'running'
            ? message.status === 'streaming'
              ? 'running'
              : 'stopped'
            : tool.status;
        const kind = kinds[item.kind];
        const status =
          state === 'running'
            ? kind.running
            : state === 'stopped'
              ? '已停止'
              : state === 'error'
                ? item.kind === 'delivery'
                  ? '被退回'
                  : '调用失败'
                : kind.done;
        return (
          <article
            key={tool.id}
            className="integration-card"
            data-kind={item.kind}
            data-state={state}
          >
            <header>
              <span className="integration-mark" aria-hidden>
                <Icon icon={kind.icon} size={18} />
              </span>
              <div className="integration-heading">
                <span className="integration-label">
                  {kind.label}
                  <span>·</span>
                  {item.action}
                </span>
                <strong>{item.name}</strong>
              </div>
              <span className="integration-status" role="status">
                <i aria-hidden />
                {status}
              </span>
            </header>
            {item.stage && (
              <ol className="integration-stages" aria-label="交付流程的阶段">
                {deliveryStages.map((stage) => (
                  <li key={stage.id} aria-current={stage.id === item.stage ? 'step' : undefined}>
                    {stage.label}
                  </li>
                ))}
              </ol>
            )}
            {item.description && <p className="integration-description">{item.description}</p>}
            {item.facts.length > 0 && (
              <dl className="integration-facts">
                {item.facts.map((fact) => (
                  <div key={fact.label}>
                    <dt>{fact.label}</dt>
                    {fact.items ? (
                      <dd>
                        <ol>
                          {fact.items.map((line, index) => (
                            <li key={index}>{line}</li>
                          ))}
                        </ol>
                      </dd>
                    ) : (
                      <dd>{fact.value}</dd>
                    )}
                  </div>
                ))}
              </dl>
            )}
            {state === 'error' && tool.output && (
              <p className="integration-error">{tool.output.slice(0, 500)}</p>
            )}
          </article>
        );
      })}
    </div>
  );
}
