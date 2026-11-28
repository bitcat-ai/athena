import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DELIVERY_SKILL, DeliveryFlow, FOLLOW_UP, observationContext, recordingOfPreview } from '../src/main/delivery-flow';
import type { HubPack } from '../src/main/knowledge-hub';
import { deliveryStage, type DeliveryState } from '../src/shared/delivery';
import type { RecordedStep, Recording } from '../src/shared/types';

const component = (workspace: string) => ({
  repository: `https://git.example.com/shop/${workspace}.git`,
  workspace,
  directory: `/home/dev/${workspace}`,
});
function pack(flow?: { confirmPlan: boolean }): HubPack {
  return {
    id: 'shop',
    directory: '/nowhere',
    sections: [],
    frequency: new Map(),
    manifest: {
      version: 1,
      name: '订单管理',
      match: [],
      components: { frontend: component('shop-fe'), backend: component('shop-server') },
      ...(flow ? { flow } : {}),
    },
  };
}
/** A flow whose state lives in a map, over a checkout that holds exactly `files`. */
function world(files: string[] = ['views/orders/OrderList/index.vue', 'api/orders/list.js']) {
  const saved = new Map<string, DeliveryState>();
  const asked: string[] = [];
  const flow = new DeliveryFlow({
    read: (id) => saved.get(id),
    write: (id, state) => saved.set(id, structuredClone(state)),
    exists: async (_pack, role, paths) => {
      asked.push(`${role}: ${paths.join(',')}`);
      return paths.map((item) => files.includes(item));
    },
  });
  const id = 'conversation-1';
  const ok = (text: object = {}): { text: string; isError?: boolean } => ({ text: JSON.stringify(text) });
  return { flow, saved, asked, id, ok };
}
const plan = {
  summary: '列表页加导出按钮，调用已有的导出接口',
  changes: [{ component: 'frontend', path: 'views/orders/OrderList/index.vue', change: '加按钮和 handleExport' }],
  interfaces: ['POST /order/export（已有）'],
  verification: ['点导出，下载到 Excel，行数与列表一致'],
};

test('nothing is built before the person has agreed to the requirements and to the plan', async () => {
  const w = world();
  const p = pack();
  const refused = (name: string, args: Record<string, unknown> = { component: 'frontend' }) =>
    w.flow.refuse(w.id, p, name, args);
  const note = (name: string, args: Record<string, unknown>, result = w.ok()) => w.flow.note(w.id, p, name, args, result);

  // 1. The person describes what they want; drawing on the page is free, code is not.
  w.flow.begin(w.id, p, '在新增旁边放一个导出按钮');
  assert.equal(refused('workbench_browser_edit', {}), undefined);
  assert.equal(refused('workbench_code_exec'), undefined);
  assert.match(refused('workbench_code_write')!, /需求文档/);
  assert.equal(w.flow.readOnly(w.id, p), true);
  assert.match(w.flow.brief(w.id, p, 0), /阶段：画（页面上现有 0 处预览改动）/);

  // 2. "Build it": the requirements are written only after the Skill was read, and then wait.
  w.flow.begin(w.id, p, '把它实现了吧');
  assert.match(refused('workbench_prd_save', {})!, new RegExp(DELIVERY_SKILL));
  note('workbench_skill_read', { name: 'another-skill' });
  assert.ok(refused('workbench_prd_save', {}));
  note('workbench_skill_read', { name: DELIVERY_SKILL });
  assert.equal(refused('workbench_prd_save', {}), undefined);
  note('workbench_prd_save', { title: '订单列表导出' });
  assert.deepEqual(deliveryStage(w.saved.get(w.id)), { stage: 'requirements', waiting: true });
  // In the same turn the plan cannot follow: the person has not spoken since.
  assert.match(refused('workbench_plan_save', {})!, /还没有得到确认/);
  assert.match(refused('workbench_code_write')!, /还没有得到确认/);
  assert.match(w.flow.brief(w.id, p, 1), /等用户确认《订单列表导出》/);

  // The host's own follow-up is not the person's word.
  w.flow.begin(w.id, p, `${FOLLOW_UP}把刚才的改动提交并推送`);
  assert.match(refused('workbench_plan_save', {})!, /还没有得到确认/);

  // 3. The person agrees: the plan needs the page located, the code read, and paths that exist.
  w.flow.begin(w.id, p, '确认');
  assert.deepEqual(deliveryStage(w.saved.get(w.id)), { stage: 'plan', waiting: false });
  assert.match(refused('workbench_plan_save', {})!, /workbench_knowledge_locate/);
  note('workbench_knowledge_locate', {}, w.ok({ matched: true }));
  note('workbench_knowledge_read', { ref: 'shop:flows.md#2' });
  assert.equal(refused('workbench_plan_save', {}), undefined);
  const unread = await w.flow.plan(w.id, p, plan);
  assert.equal(unread.isError, true);
  assert.match(unread.text, /前端[\s\S]*读过代码/);
  // A search that found nothing (a failure code) is still a look at the code.
  note('workbench_code_exec', { component: 'frontend', command: 'grep -rn export .' }, { text: '{"exit_code":1,"output":""}', isError: true });
  const missing = await w.flow.plan(w.id, p, {
    ...plan,
    changes: [
      { component: 'frontend', path: 'views/orders/Missing.vue', change: '改' },
      { component: 'frontend', path: 'api/orders/list.js', change: '新建', new: true },
    ],
  });
  assert.equal(missing.isError, true);
  assert.match(missing.text, /views\/orders\/Missing\.vue（不存在）/);
  assert.match(missing.text, /api\/orders\/list\.js（标为新建，但已经存在）/);
  for (const bad of ['../outside.js', '/etc/passwd', '.git/config'])
    assert.equal((await w.flow.plan(w.id, p, { ...plan, changes: [{ component: 'frontend', path: bad, change: 'x' }] })).isError, true, bad);
  // A refusal says exactly what is wrong, so nobody has to try throwaway plans to find the rule.
  assert.match((await w.flow.plan(w.id, p, { ...plan, verification: [] })).text, /verification 需要 1 到 8 条/);
  assert.match(
    (await w.flow.plan(w.id, p, { ...plan, changes: [{ ...plan.changes[0], change: '改'.repeat(1201) }] })).text,
    /changes 第 1 条的 change 有 1201 字，超过上限 1200 字/,
  );
  assert.match((await w.flow.plan(w.id, p, { ...plan, changes: [{ component: 'mobile', path: 'a.js', change: 'x' }] })).text, /没有登记这个组件/);
  assert.match((await w.flow.plan(w.id, p, { ...plan, risks: ['好', ''] })).text, /risks 第 2 条 不能为空/);
  // A long but honest description of a change is accepted.
  assert.equal(w.saved.get(w.id)!.plan, undefined);
  const made = await w.flow.plan(w.id, p, plan);
  assert.equal(made.isError, undefined, made.text);
  const result = JSON.parse(made.text);
  assert.deepEqual(result.changes, [{ ...plan.changes[0], new: false, exists: true }]);
  assert.deepEqual(result.basis, { knowledge_sections: 1, frontend_reads: 1, backend_reads: 0 });
  assert.match(result.next, /请用户确认/);
  assert.deepEqual(w.asked.at(-1), 'frontend: views/orders/OrderList/index.vue');
  // The plan waits for the person as the requirements did.
  assert.deepEqual(deliveryStage(w.saved.get(w.id)), { stage: 'plan', waiting: true });
  assert.match(refused('workbench_code_write')!, /技术方案刚展示/);
  assert.equal(w.flow.readOnly(w.id, p), true);

  // 4. The person agrees: the planned component may be changed, the other may not.
  w.flow.begin(w.id, p, '可以，开始吧');
  assert.equal(w.flow.readOnly(w.id, p), false);
  assert.equal(refused('workbench_code_write'), undefined);
  assert.match(refused('workbench_code_write', { component: 'backend' })!, /技术方案里没有后端的改动/);
  assert.match(w.flow.brief(w.id, p, 1), /阶段：实施[\s\S]*先看用户这条消息/);
  note('workbench_code_write', { component: 'frontend', path: 'views/orders/OrderList/index.vue' });
  note('workbench_code_write', { component: 'frontend', path: 'utils/download.js' });
  assert.deepEqual(w.flow.outside(w.id, p, 'frontend'), ['utils/download.js']);
  // Published only after the change took effect.
  assert.match(refused('workbench_code_publish')!, /workbench_code_apply/);
  note('workbench_code_apply', { component: 'frontend' }, w.ok({ applied: true }));
  assert.deepEqual(deliveryStage(w.saved.get(w.id)), { stage: 'deliver', waiting: false });
  assert.equal(refused('workbench_code_publish'), undefined);

  // The agent stops at "it works": the host asks once for the ending.
  assert.match(w.flow.ending(w.id)!, new RegExp(`^${FOLLOW_UP}把刚才的改动提交并推送`));
  assert.equal(w.flow.ending(w.id), undefined);
  note(
    'workbench_code_publish',
    { component: 'frontend' },
    w.ok({ published: true, branch: 'athena/export-20260102-ab12', merge_request: 'https://git.example.com/shop/shop-fe/-/merge_requests/7' }),
  );
  assert.deepEqual(deliveryStage(w.saved.get(w.id)), { stage: 'verify', waiting: false });
  assert.match(w.flow.brief(w.id, p, 0), /已交付：前端 athena\/export-20260102-ab12（合并请求 https:\/\/git\.example\.com[\s\S]*workbench_browser_guide/);
  note('workbench_browser_guide', {});
  assert.equal(w.saved.get(w.id)!.guided, true);

  // New requirements: what was planned for the old ones no longer stands.
  w.flow.begin(w.id, p, '还要能选导出哪些列');
  note('workbench_prd_save', { title: '订单列表导出（可选列）' });
  assert.equal(w.saved.get(w.id)!.plan, undefined);
  assert.match(refused('workbench_code_write')!, /还没有得到确认/);
});

test('the requirements wait for the entry of the bundled Skill, not for a package or a file that shares its name', () => {
  const w = world();
  const p = pack();
  const waiting = () => w.flow.refuse(w.id, p, 'workbench_prd_save', {});
  const read = (args: Record<string, unknown>) =>
    w.flow.note(w.id, p, 'workbench_skill_read', { name: DELIVERY_SKILL, ...args }, w.ok());
  w.flow.begin(w.id, p, '把它实现了吧');

  read({ source: 'library' });
  assert.match(waiting()!, new RegExp(DELIVERY_SKILL));
  read({ id: 'library-1' });
  assert.match(waiting()!, new RegExp(DELIVERY_SKILL));
  read({ resource: 'references/notes.md' });
  assert.match(waiting()!, new RegExp(DELIVERY_SKILL));

  read({ source: 'builtin', resource: 'SKILL.md' });
  assert.equal(waiting(), undefined);
});

test('a plan that need not be confirmed opens the build in the same turn', async () => {
  const w = world();
  const p = pack({ confirmPlan: false });
  const note = (name: string, args: Record<string, unknown>, result = w.ok()) => w.flow.note(w.id, p, name, args, result);
  w.flow.begin(w.id, p, '实现它');
  note('workbench_skill_read', { name: DELIVERY_SKILL });
  note('workbench_prd_save', { title: '导出' });
  w.flow.begin(w.id, p, '确认');
  note('workbench_knowledge_locate', {}, w.ok({ matched: true }));
  note('workbench_code_exec', { component: 'frontend' }, w.ok({ exit_code: 0 }));
  const made = await w.flow.plan(w.id, p, plan);
  assert.match(JSON.parse(made.text).next, /按方案实施/);
  assert.equal(w.flow.refuse(w.id, p, 'workbench_code_write', { component: 'frontend' }), undefined);
  assert.equal(w.flow.readOnly(w.id, p), false);
});

const step = (more: Partial<RecordedStep>): RecordedStep => ({
  id: Math.random().toString(36).slice(2),
  kind: 'click',
  description: '点击「导出」',
  timestamp: 1000,
  url: 'https://shop.example.com/console/',
  source: 'human',
  target: { name: '导出' },
  ...more,
});
const nothing = { within: 1800, requests: 0, changes: 0, navigated: false };

test('a recording handed over is told as what the browser saw, and that turn only says what it means', () => {
  const recording: Recording = {
    id: 'r1',
    title: '录制',
    startedAt: 1000,
    endedAt: 9000,
    steps: [
      step({ kind: 'navigate', description: '打开 https://shop.example.com/console/', target: undefined }),
      step({ preview: 'agent', response: nothing }),
      step({ preview: 'agent', response: nothing }),
      step({ preview: 'agent', response: { ...nothing, within: 600 } }),
      step({ description: '点击「查询」', target: { name: '查询' }, response: { within: 1800, requests: 1, changes: 12, navigated: false } }),
    ],
  };
  assert.equal(recordingOfPreview(recording), true);
  assert.equal(recordingOfPreview({ ...recording, steps: recording.steps.slice(4) }), false);
  const told = observationContext(recording, (value) => value);
  assert.match(told, /^<athena_recording>\n用户刚录了一段网页操作交给你看，共 5 步，用时 8 秒/);
  assert.match(told, /2\. 点击「导出」 —— 预览元素：你画在页面上的，网站里还没有；页面没有反应/);
  assert.match(told, /5\. 点击「查询」 —— 其间页面发出 1 个请求，页面内容有变化/);
  assert.match(told, /归纳：点击「导出」3 次，页面都没有反应；它是画在页面上的预览元素，网站里还没有它。/);
  assert.ok(told.endsWith('</athena_recording>'));

  const w = world();
  const p = pack();
  w.flow.begin(w.id, p, '在新增旁边放一个导出按钮');
  w.flow.note(w.id, p, 'workbench_skill_read', { name: DELIVERY_SKILL }, w.ok());
  w.flow.begin(w.id, p, '看看我刚录的这段操作', told);
  assert.match(w.flow.brief(w.id, p, 1), /这一轮：用户交来一段录制[\s\S]*问用户要不要把它实现/);
  for (const name of ['workbench_prd_save', 'workbench_plan_save', 'workbench_code_write'])
    assert.match(w.flow.refuse(w.id, p, name, { component: 'frontend' })!, /只是交来一段录制/, name);
  // Looking at the page is still allowed.
  assert.equal(w.flow.refuse(w.id, p, 'workbench_browser_snapshot', {}), undefined);
  // The person's answer opens the requirements.
  w.flow.begin(w.id, p, '要，实现吧');
  assert.equal(w.flow.refuse(w.id, p, 'workbench_prd_save', {}), undefined);
});

test('another business is another piece of work, and a conversation off any pack has no state', () => {
  const w = world();
  w.flow.begin(w.id, pack(), '实现它');
  w.flow.note(w.id, pack(), 'workbench_skill_read', { name: DELIVERY_SKILL }, w.ok());
  assert.equal(w.saved.get(w.id)!.skill, true);
  const other = { ...pack(), id: 'billing' };
  w.flow.begin(w.id, other, '这页也加一个');
  assert.equal(w.saved.get(w.id)!.pack, 'billing');
  assert.equal(w.saved.get(w.id)!.skill, undefined);
  assert.equal(w.flow.peek('nobody'), undefined);
  assert.equal(w.flow.ending('nobody'), undefined);
});
