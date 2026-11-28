import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolIntegration } from '../src/shared/tool-integrations';
import type { ToolCall } from '../src/shared/types';

test('integration cards show returned knowledge, without exposing transfer credentials', () => {
  const call: ToolCall = {
    id: '1',
    name: 'workbench_repository_resolve',
    input: {},
    status: 'done',
    output: JSON.stringify({
      repository: 'https://example.test/crm.git',
      application: 'crm',
      module: 'customers',
      components: { frontend: { root: 'frontend' }, backend: { root: 'backend' } },
      bundleUrl: 'http://example.test/secret-token/bundle',
      uploadUrls: { frontend: 'secret' },
    }),
  };
  const card = toolIntegration(call)!;
  assert.equal(card.kind, 'mcp');
  assert(card.facts.some((fact) => fact.value === 'frontend'));
  assert(!JSON.stringify(card).includes('secret'));
  assert.deepEqual(toolIntegration({ ...call, status: 'error' })?.facts, []);
  assert.equal(toolIntegration({ ...call, name: 'neo_read' }), undefined);
});

test('a Skill is named from the actual read result and handles incomplete output', () => {
  const call: ToolCall = {
    id: '1',
    name: 'workbench_skill_read',
    input: { name: 'business-context' },
    status: 'running',
  };
  assert.equal(toolIntegration(call)?.name, 'business-context');
  assert.equal(
    toolIntegration({ ...call, status: 'done', output: '{incomplete' })?.description,
    undefined,
  );
  assert.equal(
    toolIntegration({
      ...call,
      status: 'done',
      output: JSON.stringify({ title: '业务领域核对', description: '观察页面并核对资料' }),
    })?.name,
    '业务领域核对',
  );
});

test('the requirements and the plan show as documents of the delivery flow, from what was actually said', () => {
  const requirements = toolIntegration({
    id: '1',
    name: 'workbench_prd_save',
    input: { title: '订单列表导出', requirements: ['列表右上角有「导出」按钮', '导出当前查询条件下的全部结果'], acceptance: ['点导出，下载到 Excel'] },
    status: 'done',
    output: JSON.stringify({ status: 'recorded' }),
  })!;
  assert.equal(requirements.kind, 'delivery');
  assert.equal(requirements.stage, 'requirements');
  assert.equal(requirements.name, '订单列表导出');
  assert.deepEqual(
    requirements.facts.map((fact) => [fact.label, fact.items]),
    [
      ['功能范围', ['列表右上角有「导出」按钮', '导出当前查询条件下的全部结果']],
      ['验收条件', ['点导出，下载到 Excel']],
    ],
  );

  const input = {
    summary: '复用已有的导出接口，前端加按钮和调用',
    changes: [
      { component: 'frontend', path: 'views/orders/OrderList/index.vue', change: '加按钮和 handleExport' },
      { component: 'backend', path: 'src/order/ExportController.java', change: '新增导出接口', new: true },
    ],
    interfaces: ['POST /order/export（新增）'],
    verification: ['点导出，文件行数与列表一致'],
  };
  const plan = toolIntegration({
    id: '2',
    name: 'workbench_plan_save',
    input,
    status: 'done',
    output: JSON.stringify({
      status: 'saved',
      changes: [
        { ...input.changes[0], new: false, exists: true },
        { ...input.changes[1], exists: false },
      ],
      basis: { knowledge_sections: 2, frontend_reads: 5, backend_reads: 3 },
    }),
  })!;
  assert.equal(plan.stage, 'plan');
  assert.equal(plan.name, input.summary);
  assert.equal(plan.description, undefined);
  // A long summary is headed by its first sentence and given in full below it.
  const long = toolIntegration({
    id: '5',
    name: 'workbench_plan_save',
    input: { ...input, summary: '只改前端，不动后端。页面由远端配置渲染，所以在页面文件里注入按钮。' },
    status: 'running',
  })!;
  assert.equal(long.name, '只改前端，不动后端。');
  assert.equal(long.description, '只改前端，不动后端。页面由远端配置渲染，所以在页面文件里注入按钮。');
  assert.deepEqual(plan.facts.find((fact) => fact.label === '改动')?.items, [
    '前端 · views/orders/OrderList/index.vue（已核对存在）：加按钮和 handleExport',
    '后端 · src/order/ExportController.java（新建）：新增导出接口',
  ]);
  assert.equal(plan.facts.find((fact) => fact.label === '依据')?.value, '知识 2 节 · 前端代码 5 次 · 后端代码 3 次');
  assert.equal(plan.facts.some((fact) => fact.label === '风险'), false);
  // A plan the host sent back still shows what was proposed, without the host's check marks.
  const rejected = toolIntegration({ id: '3', name: 'workbench_plan_save', input, status: 'error', output: '方案里的路径和工作区对不上' })!;
  assert.match(rejected.facts[0].items![0], /^前端 · views\/orders\/OrderList\/index\.vue：/);

  const published = toolIntegration({
    id: '4',
    name: 'workbench_code_publish',
    input: { component: 'frontend', message: 'feat: export' },
    status: 'done',
    output: JSON.stringify({
      published: true,
      branch: 'athena/export-20260102-ab12',
      merge_request: 'https://git.example.com/shop/console/-/merge_requests/7',
      preview: 'https://shop.example.com/console/#/orders/OrderList',
      outside_plan: ['utils/download.js'],
    }),
  })!;
  assert.equal(published.stage, 'deliver');
  assert.equal(published.facts.find((fact) => fact.label === '合并请求')?.value, 'https://git.example.com/shop/console/-/merge_requests/7');
  assert.equal(published.facts.find((fact) => fact.label === '预览地址')?.value, 'https://shop.example.com/console/#/orders/OrderList');
  assert.equal(published.facts.find((fact) => fact.label === '方案之外')?.value, 'utils/download.js');
});
