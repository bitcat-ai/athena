/** Built Electron, isolated profiles, a local stdio MCP, and real native config files. No upstream model turn. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { _electron as electron, expect } from '@playwright/test';

const root = await mkdtemp(path.join(tmpdir(), 'athena-integrations-ui-'));
const home = path.join(root, 'home'),
  workspace = path.join(root, 'project'),
  profile = path.join(root, 'profile');
const shots = process.env.ATHENA_TEST_OUTPUT;
for (const dir of [home, workspace, profile, ...(shots ? [shots] : [])])
  await mkdir(dir, { recursive: true });
await writeFile(
  path.join(profile, 'workspace.json'),
  JSON.stringify({
    settings: { agent: 'codex', workspace, workspaceMode: 'project' },
    recordings: [],
    conversations: [
      {
        id: 'management',
        title: 'Integrations',
        agent: 'codex',
        workspace,
        messages: [],
        updatedAt: 1,
      },
    ],
    onboarding: {
      version: 1,
      status: 'complete',
      stage: 'ready',
      required: false,
      workspaceConfirmed: workspace,
    },
  }),
);
const label = 'verified from native file';
await writeFile(path.join(workspace, 'label.txt'), label);
const script = path.join(workspace, 'server.cjs');
await writeFile(
  script,
  [
    'const fs=require("node:fs"),readline=require("node:readline");',
    'readline.createInterface({input:process.stdin}).on("line",l=>{const m=JSON.parse(l);if(m.id===undefined)return;let result;',
    'if(m.method==="initialize")result={protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"project-docs",version:"1"}};',
    'else if(m.method==="tools/list")result={tools:[{name:"read_label",description:"Read the project label",inputSchema:{type:"object"},annotations:{readOnlyHint:true}}]};',
    'else if(m.method==="tools/call")result={content:[{type:"text",text:fs.readFileSync(process.argv[2],"utf8")} ]};else result={};',
    'console.log(JSON.stringify({jsonrpc:"2.0",id:m.id,result}));});',
  ].join('\n'),
);
const projectMcp = path.join(workspace, '.mcp.json');
await writeFile(
  projectMcp,
  JSON.stringify(
    {
      mcpServers: {
        'legacy-docs': {
          command: process.execPath,
          args: [script, path.join(workspace, 'label.txt')],
        },
      },
    },
    null,
    2,
  ),
);
const env = {
  ...process.env,
  HOME: home,
  CODEX_HOME: path.join(home, '.codex'),
  CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
  KIMI_CODE_HOME: path.join(home, '.kimi-code'),
  PI_CODING_AGENT_DIR: path.join(home, '.pi/agent'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  WORKBENCH_USER_DATA_DIR: profile,
  WORKBENCH_DEV_SERVER_URL: '',
  OPENCODE_CONFIG_DIR: path.join(home, '.config/opencode'),
};
const entry = process.env.ATHENA_TEST_ENTRY || path.resolve('tests/electron-background.cjs');
const app = await electron.launch({
  args: [entry, '--use-mock-keychain'],
  cwd: path.resolve(entry, '../..'),
  env,
});
try {
  const page = await app.firstWindow({ timeout: 20000 });
  page.setDefaultTimeout(20000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('.sidebar-settings').click();
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  const section = page.locator('.integration-manager');
  const row = (name: string) =>
    section.getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
  const dialog = () => page.getByRole('dialog');
  await expect(row('legacy-docs')).toHaveCount(1);
  await section.getByRole('button', { name: '添加服务', exact: true }).click();
  await dialog().getByLabel('服务名称', { exact: true }).fill('project-docs');
  await dialog().getByLabel('启动命令', { exact: true }).fill(process.execPath);
  await dialog()
    .getByLabel('命令参数', { exact: true })
    .fill(script + '\n' + path.join(workspace, 'label.txt'));
  if (shots)
    await page.screenshot({ animations: 'disabled', path: path.join(shots, 'mcp-add.png') });
  await dialog().getByRole('button', { name: '保存服务' }).click();
  await expect(dialog()).toHaveCount(0, { timeout: 30000 });
  const entryRow = row('project-docs');
  await entryRow.getByRole('button', { name: '连接', exact: true }).click();
  await expect(entryRow).toContainText('1 个工具', { timeout: 25000 });
  if (shots)
    await page.screenshot({ animations: 'disabled', path: path.join(shots, 'mcp-management.png') });
  await entryRow.getByRole('button', { name: '管理 project-docs' }).click();
  await dialog().getByRole('button', { name: '同步到 CLI' }).click();
  await expect(dialog().getByLabel('同步预览')).toContainText('config.toml');
  await dialog().getByRole('button', { name: '确认同步' }).click();
  await expect(dialog()).toHaveCount(0);
  const codexFile = path.join(workspace, '.codex/config.toml');
  const written = await readFile(codexFile, 'utf8');
  assert.match(written, /project-docs/);
  assert.ok(written.includes(script));
  console.log('PASS add, connect, catalog, and standalone Codex config from production UI');
  await writeFile(path.join(workspace, 'updated.txt'), 'updated native MCP label');
  await writeFile(codexFile, written.replace('label.txt', 'updated.txt'));
  await section.getByRole('button', { name: '刷新 MCP 服务' }).click();
  await entryRow.getByRole('button', { name: '管理 project-docs' }).click();
  await expect(dialog()).toContainText('CLI 已更改');
  await dialog().getByRole('button', { name: '查看差异' }).click();
  await expect(dialog().getByRole('button', { name: '采用 CLI 版本' })).toBeEnabled();
  if (shots)
    await page.screenshot({ animations: 'disabled', path: path.join(shots, 'mcp-readback.png') });
  await dialog().getByRole('button', { name: '采用 CLI 版本' }).click();
  await expect(dialog()).toHaveCount(0);
  await entryRow.getByRole('button', { name: '管理 project-docs' }).click();
  await dialog().getByRole('button', { name: '编辑定义' }).click();
  await expect(dialog().getByLabel('命令参数', { exact: true })).toHaveValue(
    new RegExp('updated.txt'),
  );
  await page.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await section.getByRole('button', { name: '从 CLI 导入' }).click();
  const source = dialog().getByRole('listitem').filter({ hasText: 'legacy-docs' });
  await source.getByRole('button', { name: '导入', exact: true }).click();
  await dialog().getByRole('button', { name: '确认导入' }).click();
  await expect(dialog()).toHaveCount(0);
  await section.getByRole('button', { name: '资料库', exact: true }).click();
  await expect(row('legacy-docs')).toHaveCount(1);
  await section.getByLabel('搜索 MCP 服务').fill('no-such-service');
  await expect(section).toContainText('没有匹配的服务');
  await section.getByLabel('搜索 MCP 服务').fill('');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1060, 720));
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.classList.add('dark');
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (shots)
    await page.screenshot({
      animations: 'disabled',
      path: path.join(shots, 'mcp-dark-narrow.png'),
    });
  assert.ok(await section.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  console.log('PASS CLI import, reverse update, filter, keyboard dismissal and narrow dark layout');
  const skill = path.join(workspace, 'portable-guide');
  await mkdir(path.join(skill, 'references'), { recursive: true });
  await writeFile(
    path.join(skill, 'SKILL.md'),
    '---\nname: portable-guide\ndescription: Read the sample project guide\n---\nRead references/label.txt\n',
  );
  await writeFile(path.join(skill, 'references/label.txt'), label);
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, skill);
  await page.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Skill 服务' })).toBeVisible();
  await section.getByRole('button', { name: '添加 Skill' }).click();
  await dialog().getByRole('button', { name: '选择 Skill 文件夹' }).click();
  await expect(dialog()).toHaveCount(0);
  await row('portable-guide').getByRole('button', { name: '管理 portable-guide' }).click();
  await dialog().getByRole('button', { name: '同步到 CLI' }).click();
  await dialog().locator('[data-choice-label="目标 CLI"]').click();
  await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
  await dialog().getByRole('button', { name: '确认同步' }).click();
  await expect(dialog()).toHaveCount(0);
  assert.equal(
    await readFile(
      path.join(workspace, '.claude/skills/portable-guide/references/label.txt'),
      'utf8',
    ),
    label,
  );
  const managed = section
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: '管理 portable-guide' }) });
  await managed.getByRole('button', { name: '启用服务' }).click();
  await expect(managed).toContainText('服务已启用');
  await section.getByRole('button', { name: '已启用', exact: true }).click();
  await expect(managed.getByRole('button', { name: '用于任务' })).toBeEnabled();
  if (shots) {
    await page.screenshot({
      animations: 'disabled',
      path: path.join(shots, 'skill-services-dark.png'),
    });
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark');
      document.documentElement.dataset.theme = 'light';
    });
    await page.screenshot({ animations: 'disabled', path: path.join(shots, 'skill-services.png') });
  }
  await managed.getByRole('button', { name: '管理 portable-guide' }).click();
  await dialog().locator('.skill-files summary').click();
  await expect(
    dialog().locator('.skill-files li').filter({ hasText: 'references/label.txt' }),
  ).toBeVisible();
  await dialog().getByRole('button', { name: '核验安装包' }).click();
  await expect(dialog()).toContainText('已核对 SKILL.md 和完整包（2 个文件）');
  if (shots)
    await page.screenshot({
      animations: 'disabled',
      path: path.join(shots, 'skill-service-detail.png'),
    });
  await page.keyboard.press('Escape');
  await expect(dialog()).toHaveCount(0);
  await writeFile(
    path.join(workspace, '.claude/skills/portable-guide/references/label.txt'),
    'revised by native CLI',
  );
  await section.getByRole('button', { name: '刷新 Skills' }).click();
  await managed.getByRole('button', { name: '管理 portable-guide' }).click();
  const binding = dialog().locator('.library-binding').filter({ hasText: 'Claude Code' });
  await expect(binding).toContainText('CLI 已更改');
  await binding.getByRole('button', { name: '查看差异' }).click();
  await expect(dialog().getByLabel('同步预览')).toContainText('references/label.txt');
  await dialog().getByRole('button', { name: '采用 CLI 版本' }).click();
  await expect(dialog()).toHaveCount(0);
  await managed.getByRole('button', { name: '停用服务' }).click();
  await section.getByRole('button', { name: '资料库', exact: true }).click();
  await expect(managed).toContainText('已停用');
  await expect(managed.getByRole('button', { name: '用于任务' })).toBeDisabled();
  await managed.getByRole('button', { name: '启用服务' }).click();
  await expect(managed.getByRole('button', { name: '用于任务' })).toBeEnabled();
  await row('portable-guide').getByRole('button', { name: '管理 portable-guide' }).click();
  await dialog().getByRole('button', { name: '同步到 CLI' }).click();
  await dialog().getByRole('button', { name: '确认同步' }).click();
  await expect(dialog()).toHaveCount(0);
  assert.equal(
    await readFile(
      path.join(workspace, '.agents/skills/portable-guide/references/label.txt'),
      'utf8',
    ),
    'revised by native CLI',
  );
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  await row('project-docs').getByRole('button', { name: '管理 project-docs' }).click();
  await dialog().getByRole('button', { name: '同步到 CLI' }).click();
  await dialog().locator('[data-choice-label="目标 CLI"]').click();
  await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
  await dialog().locator('[data-choice-label="配置范围"]').click();
  await page.getByRole('option', { name: '本机用户', exact: true }).click();
  await dialog().getByRole('button', { name: '确认同步' }).click();
  await expect(dialog()).toHaveCount(0);
  assert.ok(
    (await readFile(path.join(home, '.claude/.claude.json'), 'utf8')).includes('project-docs'),
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS complete skill package from picker through native installation and task selection',
  );
  if (process.env.ATHENA_TEST_KEEP_PROJECT)
    console.log('Retained isolated native fixtures: ' + root);
} finally {
  await app.close();
  if (!process.env.ATHENA_TEST_KEEP_PROJECT) await rm(root, { recursive: true, force: true });
}
