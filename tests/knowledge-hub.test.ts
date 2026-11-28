import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { KnowledgeHub, pageRoute, parseManifest, terms } from '../src/main/knowledge-hub';

const sha = '0123456789abcdef0123456789abcdef01234567';
const site = 'https://shop.example.com/console/';
const manifest = {
  version: 1,
  name: '订单管理',
  match: [`${site}*`],
  view: 'views/{route}/index.vue',
  preview: `${site}#/{route}`,
  components: {
    frontend: {
      repository: 'https://git.example.com/shop/console.git',
      baseline: sha,
      workspace: 'shop-fe',
      directory: '/home/dev/console',
      note: '保存后自动重新编译',
    },
    backend: {
      repository: 'https://git.example.com/shop/server.git',
      workspace: 'shop-server',
      directory: '/home/dev/server',
      apply: ['make build', 'make restart'],
      keepLocal: ['local.properties'],
    },
  },
};
const documents: Record<string, string> = {
  'README.md': '# 订单管理知识库\n\n从页面到接口的索引。\n',
  'pages.md': [
    '# 页面清单',
    '## 订单',
    '- views/orders/OrderList/index.vue（页面）',
    '- views/orders/OrderDetail/index.vue（页面）',
    '## 退款',
    '- views/refund/RefundList/index.vue（页面）',
  ].join('\n'),
  'flows.md': [
    '# 流程追踪',
    '## 订单列表：查询和导出分开定位',
    '页面配置在 views/orders/config.js，请求封装在 api/orders/list.js。',
    '`POST /order/list` 和 `/order/export` 对应 OrderController，导出是独立请求。',
    '## 退款：先审核再执行',
    '退款由 RefundController 处理，属于资金操作。',
  ].join('\n'),
  'reference/backend.md': [
    '# 后端接口索引',
    '## 模块',
    `#### [OrderController](https://git.example.com/shop/server/-/blob/${sha}/src/order/OrderController.java)`,
    `- [\`POST /order/list\`](https://git.example.com/shop/server/-/blob/${sha}/src/order/OrderController.java#L40) → \`list()\``,
    `- [\`POST /order/export\`](https://git.example.com/shop/server/-/blob/${sha}/src/order/OrderController.java#L62) → \`export()\``,
    `#### [RefundController](https://git.example.com/shop/server/-/blob/${sha}/src/refund/RefundController.java)`,
    `- [\`POST /refund/apply\`](https://git.example.com/shop/server/-/blob/${sha}/src/refund/RefundController.java#L30) → \`apply()\``,
  ].join('\n'),
};

async function packs(t: TestContext, hub: unknown = manifest) {
  const root = await mkdtemp(path.join(tmpdir(), 'athena-hub-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = path.join(root, 'shop');
  await mkdir(path.join(pack, 'reference'), { recursive: true });
  await writeFile(path.join(pack, 'hub.json'), typeof hub === 'string' ? hub : JSON.stringify(hub));
  for (const [name, body] of Object.entries(documents)) await writeFile(path.join(pack, name), body);
  // A folder of notes without a manifest is not a pack, and is no failure either.
  await mkdir(path.join(root, 'notes'));
  await writeFile(path.join(root, 'notes', 'README.md'), '# notes');
  return root;
}

test('a folder with a manifest is a pack; one without is left alone, a broken one is reported', async (t) => {
  const hub = new KnowledgeHub(await packs(t));
  await hub.load();
  assert.equal(hub.active, true);
  assert.equal(hub.all().length, 1);
  assert.deepEqual(hub.failures, []);
  assert.ok(hub.all()[0].sections.length >= 6);

  const broken = new KnowledgeHub(await packs(t, '{"version":1,"name":"x"}'));
  await broken.load();
  assert.equal(broken.active, false);
  assert.match(broken.failures[0].message, /match/);

  const missing = new KnowledgeHub(path.join(tmpdir(), 'athena-hub-does-not-exist'));
  await missing.load();
  assert.equal(missing.active, false);
});

test('a page of the business gets a one-line hint, and looking it up names the file, the knowledge and where the code is', async (t) => {
  const hub = new KnowledgeHub(await packs(t));
  await hub.load();
  // Every turn carries only this: the lookup is the agent's own, visible call.
  const hint = hub.hint(`${site}#/orders/OrderList?tab=1`);
  assert.match(hint, /^<athena_page_knowledge>/);
  assert.match(hint, /业务「订单管理」/);
  assert.match(hint, /workbench_knowledge_locate/);
  assert.ok(hint.length < 500);
  assert.equal(hub.hint('https://other.example.com/console/#/orders/OrderList'), '');
  assert.equal(hub.hint(undefined), '');

  const found = hub.locate(`${site}#/orders/OrderList?tab=1`);
  assert.equal(found.matched, true);
  if (!found.matched) return;
  assert.equal(found.business, '订单管理');
  assert.equal(found.route, 'orders/OrderList');
  assert.equal(found.view, 'views/orders/OrderList/index.vue');
  assert.equal(found.view_registered, true);
  // One section each from the flow notes and the backend index, not four from one list.
  const documents = found.related.map((item) => item.ref.replace(/^shop:|#\d+$/g, ''));
  assert.ok(documents.includes('flows.md') && documents.includes('reference/backend.md'));
  assert.equal(new Set(documents).size, documents.length);
  assert.ok(found.related.some((item) => /OrderController/.test(item.heading)));
  assert.deepEqual(found.components.frontend, {
    repository: 'https://git.example.com/shop/console.git',
    baseline: sha,
    workspace: 'shop-fe',
    directory: '/home/dev/console',
    note: '保存后自动重新编译',
  });
  assert.equal(found.components.backend.workspace, 'shop-server');
  assert.equal(found.preview, 'https://shop.example.com/console/#/orders/OrderList');
  // The order is the delivery flow's to keep; the pack says how to look, plan, build and deliver.
  assert.match(found.how[0], /athena_delivery_flow/);
  assert.match(
    found.how.join('\n'),
    /workbench_plan_save[\s\S]*workbench_code_apply[\s\S]*workbench_code_publish[\s\S]*workbench_browser_guide/,
  );

  const guessed = hub.locate(`${site}#/orders/Unknown`);
  assert.equal(guessed.matched && guessed.view_registered, false);
  assert.equal(hub.locate('https://other.example.com/x').matched, false);
  // The tool takes the page in the browser unless it is given another address.
  const viaTool = JSON.parse(hub.call('workbench_knowledge_locate', {}, `${site}#/refund/RefundList`).text);
  assert.equal(viaTool.view, 'views/refund/RefundList/index.vue');
});

test('search weighs rare words, and a section is read in full by its reference', async (t) => {
  const hub = new KnowledgeHub(await packs(t));
  await hub.load();
  const byName = hub.search('OrderController');
  assert.match(byName[0].heading, /OrderController/);
  const byEndpoint = hub.search('order/export 导出');
  assert.ok(byEndpoint.some((hit) => hit.document === 'flows.md'));
  assert.equal(hub.search('').length, 0);
  assert.equal(hub.search('zzzz').length, 0);

  const section = hub.read(byName[0].ref)!;
  // A link to a pinned commit keeps the file and the line, not the host and the commit.
  assert.match(section.text, /源文件：src\/order\/OrderController\.java/);
  assert.match(section.text, /\]\(src\/order\/OrderController\.java#L62\)/);
  assert.ok(!section.text.includes(sha));
  assert.equal(hub.read('shop:missing.md#1'), undefined);

  const found = JSON.parse(hub.call('workbench_knowledge_search', { query: '退款 审核' }, undefined).text);
  assert.equal(found.pack, '订单管理');
  assert.match(found.hits[0].heading, /退款/);
  assert.equal(hub.call('workbench_knowledge_read', { ref: 'nope' }, undefined).isError, true);
});

test('a manifest cannot carry credentials or point outside a workspace', () => {
  const made = (change: (value: typeof manifest) => void) => {
    const value = structuredClone(manifest);
    change(value);
    return JSON.stringify(value);
  };
  assert.equal(parseManifest(JSON.stringify(manifest)).components.backend?.apply?.length, 2);
  assert.throws(
    () => parseManifest(made((value) => (value.components.frontend.repository = 'https://me:secret@git.example.com/x.git'))),
    /凭据/,
  );
  assert.throws(() => parseManifest(made((value) => (value.components.frontend.directory = 'console'))), /绝对路径/);
  assert.throws(() => parseManifest(made((value) => (value.components.frontend.directory = '/home/../etc'))), /绝对路径/);
  assert.throws(() => parseManifest(made((value) => (value.components.frontend.workspace = 'a b'))), /工作区/);
  assert.throws(() => parseManifest(JSON.stringify({ ...manifest, components: {} })), /至少/);
  // A merge request is opened as a draft unless the manifest says otherwise.
  const withRequest = (request: unknown) =>
    parseManifest(made((value) => ((value.components.frontend as Record<string, unknown>).mergeRequest = request)));
  assert.deepEqual(withRequest({ target: 'main' }).components.frontend?.mergeRequest, { target: 'main', draft: true });
  assert.equal(withRequest({ target: 'release/1.2', draft: false }).components.frontend?.mergeRequest?.draft, false);
  assert.throws(() => withRequest({ target: 'a b' }), /mergeRequest/);
  assert.throws(() => withRequest({}), /mergeRequest/);
  // The plan waits for the person's yes unless the manifest says it need not.
  assert.equal(parseManifest(JSON.stringify(manifest)).flow, undefined);
  assert.deepEqual(parseManifest(JSON.stringify({ ...manifest, flow: { confirmPlan: false } })).flow, { confirmPlan: false });
  assert.deepEqual(parseManifest(JSON.stringify({ ...manifest, flow: {} })).flow, { confirmPlan: true });
});

test('routes and terms', () => {
  assert.equal(pageRoute('https://a.example.com/app/#/orders/OrderList?x=1'), 'orders/OrderList');
  assert.equal(pageRoute('https://a.example.com/orders/list/'), 'orders/list');
  assert.equal(pageRoute('https://a.example.com/#/../etc'), undefined);
  assert.equal(pageRoute('not an address'), undefined);
  assert.deepEqual(terms('ShopOrderQuery 订单查询').sort(), ['shoporderquery', 'shop', 'order', 'query', '订单', '单查', '查询'].sort());
});
