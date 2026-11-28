import type { DeliveryStage } from './delivery';
import type { ToolCall } from './types';

export interface ToolIntegration {
  kind: 'skill' | 'mcp' | 'knowledge' | 'code' | 'delivery';
  name: string;
  action: string;
  description?: string;
  /** A fact is one value, or a list when `items` is given. */
  facts: Array<{ label: string; value: string; items?: string[] }>;
  /** The stage of the delivery flow this call belongs to, shown with the card. */
  stage?: DeliveryStage;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const text = (value: unknown, limit = 300) =>
  typeof value === 'string' ? value.slice(0, limit) : '';

/** Presentation comes from the actual call and returned fields, never the assistant's prose. */
export function toolIntegration(tool: ToolCall): ToolIntegration | undefined {
  const input = object(tool.input);
  let result: Record<string, unknown> = {};
  if (tool.status === 'done' && tool.output) {
    try {
      result = object(JSON.parse(tool.output));
    } catch {
      /* raw result remains in the timeline */
    }
  }
  if (tool.name === 'workbench_skill_read')
    return {
      kind: 'skill',
      name: text(result.title) || text(input.name) || '业务 Skill',
      action: '读取流程',
      description: text(result.description) || undefined,
      facts: result.entry ? [{ label: '来源', value: text(result.entry) }] : [],
    };
  const delivery = deliveryIntegration(tool.name, input, result);
  if (delivery) return delivery;
  const knowledge = knowledgeIntegration(tool.name, input, result);
  if (knowledge) return knowledge;
  const actions: Record<string, string> = {
    workbench_repository_resolve: '查找业务仓库',
    workbench_repository_publish: '提交测试分支',
    workbench_repository_checkout: '拉取复测代码',
  };
  if (!actions[tool.name]) return;
  const facts: ToolIntegration['facts'] = [];
  const add = (label: string, value: unknown) => {
    if (text(value)) facts.push({ label, value: text(value) });
  };
  add('应用', result.application);
  add('业务模块', result.module);
  add('代码仓库', result.repository);
  for (const [key, label] of [
    ['frontend', '前端目录'],
    ['backend', '后端目录'],
  ])
    add(label, object(object(result.components)[key]).root);
  add('基线提交', text(result.baseCommit).slice(0, 8));
  add('提交', text(result.commit).slice(0, 8));
  add('测试分支', result.targetBranch ?? result.branch);
  return { kind: 'mcp', name: '仓库映射', action: actions[tool.name], facts };
}

/**
 * The two documents the person is asked to agree to: what is to be built, and how. They are
 * drawn from the call's own input, so a document that was sent back still shows what was said.
 */
function deliveryIntegration(
  name: string,
  input: Record<string, unknown>,
  result: Record<string, unknown>,
): ToolIntegration | undefined {
  const strings = (value: unknown, limit = 400) =>
    Array.isArray(value) ? value.map((item) => text(item, limit)).filter(Boolean).slice(0, 12) : [];
  const facts: ToolIntegration['facts'] = [];
  const add = (label: string, items: string[]) => {
    if (items.length) facts.push({ label, value: items.join('；'), items });
  };
  if (name === 'workbench_prd_save') {
    add('功能范围', strings(input.requirements));
    add('验收条件', strings(input.acceptance));
    return { kind: 'delivery', name: text(input.title, 120) || '需求文档', action: '需求文档', facts, stage: 'requirements' };
  }
  if (name !== 'workbench_plan_save') return undefined;
  const parts: Record<string, string> = { frontend: '前端', backend: '后端' };
  // What the host found in the checkout comes back with the result; before that, the plan's own words.
  const checked = Array.isArray(result.changes) ? result.changes.map(object) : undefined;
  add(
    '改动',
    (checked ?? (Array.isArray(input.changes) ? input.changes.map(object) : [])).slice(0, 12).map((item) => {
      const state = !checked ? '' : item.new === true ? '（新建）' : item.exists === true ? '（已核对存在）' : '';
      return `${parts[text(item.component)] ?? text(item.component)} · ${text(item.path)}${state}：${text(item.change, 400)}`;
    }),
  );
  add('接口', strings(input.interfaces));
  add('验证', strings(input.verification));
  add('风险', strings(input.risks));
  const basis = object(result.basis);
  if (result.basis)
    facts.push({
      label: '依据',
      value: [
        `知识 ${Number(basis.knowledge_sections) || 0} 节`,
        `前端代码 ${Number(basis.frontend_reads) || 0} 次`,
        ...(Number(basis.backend_reads) ? [`后端代码 ${Number(basis.backend_reads)} 次`] : []),
      ].join(' · '),
    });
  // The heading is the plan's first sentence; the whole of it follows as the card's opening lines.
  const summary = text(input.summary, 1000).trim();
  const first = summary.split(/(?<=[。！？!?])/)[0] ?? '';
  const heading = first.length <= 90 ? first : `${first.slice(0, 88)}…`;
  return {
    kind: 'delivery',
    name: heading || '技术方案',
    action: '技术方案',
    ...(summary && summary !== heading ? { description: summary } : {}),
    facts,
    stage: 'plan',
  };
}

/** Lookups in a business knowledge pack and work on the code it points at. */
function knowledgeIntegration(
  name: string,
  input: Record<string, unknown>,
  result: Record<string, unknown>,
): ToolIntegration | undefined {
  const facts: ToolIntegration['facts'] = [];
  const add = (label: string, value: unknown) => {
    if (text(value)) facts.push({ label, value: text(value) });
  };
  const list = (value: unknown) => (Array.isArray(value) ? value.map(object) : []);
  if (name === 'workbench_knowledge_locate') {
    if (result.matched === false)
      return { kind: 'knowledge', name: '业务知识包', action: '识别页面', description: text(result.note), facts };
    add('页面路由', result.route);
    if (text(result.view))
      add('前端源文件', text(result.view) + (result.view_registered === false ? '（按约定推断，待核实）' : ''));
    for (const [key, label] of [
      ['frontend', '前端'],
      ['backend', '后端'],
    ]) {
      const part = object(object(result.components)[key]);
      add(`${label}仓库`, part.repository);
      if (text(part.workspace)) add(`${label}工作区`, `${text(part.workspace)} · ${text(part.directory)}`);
    }
    const related = list(result.related).map((item) => text(item.heading, 80)).filter(Boolean);
    if (related.length) add('相关知识', related.join('；'));
    add('预览地址', result.preview);
    return { kind: 'knowledge', name: text(result.business) || '业务知识包', action: '识别页面', facts };
  }
  if (name === 'workbench_knowledge_search') {
    add('检索词', input.query);
    const hits = list(result.hits).map((item) => text(item.heading, 80)).filter(Boolean);
    add('命中', hits.length ? hits.slice(0, 4).join('；') : result.hits ? '没有命中' : '');
    return { kind: 'knowledge', name: text(result.pack) || '业务知识包', action: '检索知识', facts };
  }
  if (name === 'workbench_knowledge_read') {
    add('文档', result.document);
    return {
      kind: 'knowledge',
      name: text(result.heading, 120).split(' › ').slice(-2).join(' › ') || '知识章节',
      action: '阅读章节',
      description: text(result.text).replace(/\s+/g, ' ').slice(0, 180) || undefined,
      facts,
    };
  }
  if (name === 'workbench_code_apply') {
    const steps = list(result.steps);
    const last = text(steps.at(-1)?.output, 2000).trim().split('\n').filter(Boolean).at(-1);
    add('结果', result.applied === false ? `第 ${String(result.failed_step)} 步失败` : last || text(result.note) || '已生效');
    return {
      kind: 'code',
      name: input.component === 'backend' ? '后端服务' : '前端页面',
      action: '让改动生效',
      facts,
    };
  }
  if (name === 'workbench_code_publish') {
    add('仓库', result.repository);
    add('分支', result.branch);
    add('提交', text(result.commit).slice(0, 10));
    const files = Array.isArray(result.files) ? result.files.map((item) => text(item).replace(/^\w+\t/, '')) : [];
    if (files.length) add('改动文件', files.slice(0, 6).join('、'));
    add('合并请求', result.merge_request);
    add('预览地址', result.preview);
    const outside = Array.isArray(result.outside_plan) ? result.outside_plan.map((item) => text(item)) : [];
    if (outside.length) add('方案之外', outside.slice(0, 6).join('、'));
    if (result.published === false) add('结果', result.reason);
    return {
      kind: 'code',
      name: input.component === 'backend' ? '后端仓库' : '前端仓库',
      action: '提交并推送',
      facts,
      ...(result.published === true ? { stage: 'deliver' as const } : {}),
    };
  }
  return undefined;
}
