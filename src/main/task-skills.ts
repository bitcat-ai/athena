import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { MAX_SELECTED_SKILLS } from './skill-injection';
import { skillResourcePage } from './portable-skill';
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
      '列出内置、已启用和本轮手动选择的 Skill。核对业务网页时先选择相关 Skill，再用 workbench_skill_read 读取流程。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'workbench_skill_resources',
    description: '列出这个 Skill 包的入口、参考资料、脚本和资源路径，供按需读取。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        id: { type: 'string' },
        source: { type: 'string', enum: ['builtin', 'library'] },
        offset: { type: 'integer', minimum: 0 },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
  {
    name: 'workbench_skill_read',
    description:
      '按名称读取真实 SKILL.md。资料库 Skill 可用 source=library 读取包内相对路径 resource。依照与当前任务相关的流程操作，并向用户说明采用的 Skill；读取 Skill 不代表已核对页面。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        id: {
          type: 'string',
          description: '资料库中的 Skill ID，可通过 workbench_skill_list 获取',
        },
        source: { type: 'string', enum: ['builtin', 'library'] },
        resource: { type: 'string' },
      },
      required: ['name'],
      additionalProperties: false,
    },
  },
];

/** Read one bundled workflow or an immutable package authorized by the turn. */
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
          ...selected.map((s) => ({
            id: s.libraryId,
            name: s.name,
            description: s.description,
            source: 'library',
          })),
        ],
      }),
    };
  if (tool !== 'workbench_skill_read' && tool !== 'workbench_skill_resources')
    throw new Error('未知的 Skill 操作');
  const builtin = skills.find((s) => s.name === args.name);
  const managed = selected.find(
    (s) =>
      s.source === 'athena' &&
      s.name === args.name &&
      (args.id === undefined || s.libraryId === args.id),
  );
  const fromLibrary =
    args.id !== undefined ||
    args.source === 'library' ||
    (!builtin && Boolean(managed) && args.source !== 'builtin');
  if (args.id !== undefined && (!managed || args.source === 'builtin'))
    throw new Error('此 Skill 不属于本轮可用目录');
  if (fromLibrary && !managed) throw new Error('本轮未选择此 Skill，或它的服务尚未启用');
  if (!fromLibrary && !builtin) throw new Error('没有找到该业务 Skill');
  const root = await realpath(
    fromLibrary ? managed!.packagePath : path.join(directory, builtin!.name),
  );
  if (tool === 'workbench_skill_resources') {
    const page = await skillResourcePage(root, args.offset, signal);
    signal.throwIfAborted();
    return {
      text: JSON.stringify({
        name: args.name,
        source: fromLibrary ? 'library' : 'builtin',
        ...page,
      }),
    };
  }
  const resource = args.resource ?? 'SKILL.md';
  if (
    typeof resource !== 'string' ||
    !resource ||
    path.isAbsolute(resource) ||
    resource.split(/[\\/]/).includes('..')
  )
    throw new Error('请使用包内相对路径');
  const file = await realpath(path.join(root, resource));
  if (!file.startsWith(root + path.sep)) throw new Error('资源位于 Skill 包之外');
  const info = await stat(file);
  const limit = !fromLibrary && resource === 'SKILL.md' ? 12 * 1024 : 1024 * 1024;
  if (!info.isFile() || info.size > limit) throw new Error('此文件无法作为 Skill 资源读取');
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
      ...(fromLibrary
        ? { id: managed!.libraryId, name: managed!.name, source: 'library', resource }
        : {
            ...builtin,
            source: 'Athena',
            entry: 'resources/skills/' + builtin!.name + '/' + resource,
          }),
      content,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }),
  };
}

/** A turn sees enabled services and its explicit selections. Reading multiple resources uses one slot. */
export function createTurnSkillService(
  directory: string,
  selected: WorkspaceSkill[],
  selectedCount: number,
  loadCatalog: () => Promise<WorkspaceSkill[]>,
  signal: AbortSignal,
) {
  const reads = new Set<string>();
  let services: Promise<WorkspaceSkill[]> | undefined;
  let pending = Promise.resolve();
  async function dispatch(tool: string, args: Record<string, unknown>) {
    signal.throwIfAborted();
    if (
      tool !== 'workbench_skill_list' &&
      args.id === undefined &&
      args.source !== 'library' &&
      skills.some((s) => s.name === args.name)
    )
      return readTaskSkill(directory, tool, args, signal);
    if (
      tool !== 'workbench_skill_list' &&
      selected.some(
        (s) => s.name === args.name && (args.id === undefined || s.libraryId === args.id),
      )
    )
      return readTaskSkill(directory, tool, args, signal, selected);
    services ??= loadCatalog()
      .then((items) =>
        items.filter(
          (s) =>
            s.source === 'athena' &&
            s.access === 'enabled' &&
            !s.userInvocableOnly &&
            s.availability === 'usable',
        ),
      )
      .catch((e) => {
        services = undefined;
        throw e;
      });
    const eligible = await services;
    signal.throwIfAborted();
    const available = [
      ...selected,
      ...eligible.filter((s) => !selected.some((item) => item.name === s.name)),
    ];
    if (tool === 'workbench_skill_list')
      return readTaskSkill(directory, tool, args, signal, available);
    const libraryRead =
      args.id !== undefined ||
      args.source === 'library' ||
      (args.source !== 'builtin' && !skills.some((s) => s.name === args.name));
    const target = libraryRead
      ? available.find(
          (s) => s.name === args.name && (args.id === undefined || args.id === s.libraryId),
        )
      : undefined;
    const newService = target && !selected.includes(target) && !reads.has(target.name);
    if (newService && selectedCount + reads.size >= MAX_SELECTED_SKILLS)
      throw new Error('本轮最多使用 ' + MAX_SELECTED_SKILLS + ' 个 Skill');
    const result = await readTaskSkill(directory, tool, args, signal, available);
    signal.throwIfAborted();
    if (newService) reads.add(target.name);
    return result;
  }
  return (tool: string, args: Record<string, unknown>) => {
    const result = pending.then(() => dispatch(tool, args));
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
