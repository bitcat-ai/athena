import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { WorkspaceSkill } from '../shared/skills';
import type { BrowserTool, ToolResult } from '../shared/types';

const skills = [
  {
    name: 'business-context',
    title: '业务领域核对',
    description: '根据当前网页、业务对象和知识库资料核对业务领域，再通过 MCP 查找对应仓库。',
  },
  {
    name: 'customer-material-review',
    title: '客户材料核对',
    description: '在客户运营页面筛选客户、逐项核对资料完整性，整理缺件与可交付材料。',
  },
  {
    name: 'page-sketch',
    title: '在页面上画改动',
    description: '按用户的话在业务页面上直接画出改动（按钮、列、文案）：怎样画得像页面原生的，用户说不好时怎样改。',
  },
  {
    name: 'page-delivery',
    title: '页面改动交付',
    description:
      '把画在业务页面上的改动变成真实代码：需求文档、技术方案、在业务沙箱里实施、分支与合并请求、页面验证，每一步做到什么程度。',
  },
];

export const taskSkillTools: BrowserTool[] = [
  {
    name: 'workbench_skill_list',
    description:
      '列出 Athena 内置业务 Skill 和本轮明确选用的资料库 Skill。核对业务网页时先选择相关 Skill，再用 workbench_skill_read 读取流程。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'workbench_skill_read',
    description:
      '按名称读取真实 SKILL.md。资料库 Skill 可用 source=library 读取包内相对路径 resource。依照与当前任务相关的流程操作，并向用户说明采用的 Skill；读取 Skill 不代表已核对页面。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        source: { type: 'string', enum: ['builtin', 'library'] },
        resource: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

/** Only bundled workflows and the immutable packages explicitly selected for this turn are readable. */
export async function readTaskSkill(
  directory: string,
  tool: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  selected: WorkspaceSkill[] = [],
): Promise<ToolResult> {
  signal.throwIfAborted();
  if (tool === 'workbench_skill_list')
    return {
      text: JSON.stringify({
        source: 'Athena',
        skills: [
          ...skills,
          ...selected.map((s) => ({ name: s.name, description: s.description, source: 'library' })),
        ],
      }),
    };
  const managed = selected.find((s) => s.source === 'athena' && s.name === args.name);
  if (
    tool === 'workbench_skill_read' &&
    (args.source === 'library' ||
      (managed && !skills.some((s) => s.name === args.name) && args.source !== 'builtin'))
  ) {
    if (!managed) throw new Error('本轮未选择此资料库 Skill');
    const resource = args.resource ?? 'SKILL.md';
    if (
      typeof resource !== 'string' ||
      !resource ||
      path.isAbsolute(resource) ||
      resource.split(/[\\/]/).includes('..')
    )
      throw new Error('请使用包内相对路径');
    const root = await realpath(managed.packagePath),
      file = await realpath(path.join(root, resource));
    if (!file.startsWith(root + path.sep)) throw new Error('资源位于 Skill 包之外');
    const info = await stat(file);
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error('此文件无法作为 Skill 资源读取');
    const bytes = await readFile(file, { signal });
    const mime = (
      {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.webp': 'image/webp',
      } as Record<string, string>
    )[path.extname(file).toLowerCase()];
    if (mime)
      return { text: resource, images: ['data:' + mime + ';base64,' + bytes.toString('base64')] };
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Error('此资源格式暂不可用于对话');
    }
    return {
      text: JSON.stringify({
        name: managed.name,
        resource,
        content,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }),
    };
  }
  const skill = skills.find((item) => item.name === args.name);
  if (tool !== 'workbench_skill_read' || !skill) throw new Error('没有找到该业务 Skill');
  const filename = path.join(directory, skill.name, 'SKILL.md');
  const content = await readFile(filename, { encoding: 'utf8', signal });
  if (Buffer.byteLength(content) > 12 * 1024) throw new Error('业务 Skill 内容超出限制');
  return {
    text: JSON.stringify({
      ...skill,
      source: 'Athena',
      entry: `resources/skills/${skill.name}/SKILL.md`,
      sha256: createHash('sha256').update(content).digest('hex'),
      content,
    }),
  };
}
