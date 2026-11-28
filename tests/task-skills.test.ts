import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { readTaskSkill } from '../src/main/task-skills';

test('business skills load actual files and reject names outside the catalog', async () => {
  const directory = path.resolve('resources/skills');
  const signal = new AbortController().signal;
  const catalog = JSON.parse(
    (await readTaskSkill(directory, 'workbench_skill_list', {}, signal)).text,
  );
  for (const skill of catalog.skills) {
    const loaded = JSON.parse(
      (await readTaskSkill(directory, 'workbench_skill_read', { name: skill.name }, signal)).text,
    );
    assert.match(loaded.content, new RegExp(`name: ${skill.name}`));
    assert.match(loaded.sha256, /^[a-f0-9]{64}$/);
    assert.equal(loaded.title, skill.title);
  }
  await assert.rejects(
    readTaskSkill(directory, 'workbench_skill_read', { name: '../../package.json' }, signal),
  );
  await assert.rejects(
    readTaskSkill(
      directory,
      'workbench_skill_read',
      { name: 'business-context' },
      AbortSignal.abort(),
    ),
  );
});

test('only the selected library package can supply a nested reference for this turn', async (t) => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(path.join(tmpdir(), 'athena-selected-skill-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'references'));
  await writeFile(path.join(dir, 'references/label.txt'), 'actual package label');
  const selected: import('../src/shared/skills').WorkspaceSkill = {
    name: 'guide',
    source: 'athena',
    availability: 'usable',
    packagePath: dir,
    entryPath: path.join(dir, 'SKILL.md'),
    diagnostics: [],
  };
  const request = { name: 'guide', source: 'library', resource: 'references/label.txt' },
    signal = new AbortController().signal;
  assert.equal(
    JSON.parse((await readTaskSkill(dir, 'workbench_skill_read', request, signal, [selected])).text)
      .content,
    'actual package label',
  );
  await assert.rejects(readTaskSkill(dir, 'workbench_skill_read', request, signal, []), /未选择/);
  await assert.rejects(
    readTaskSkill(dir, 'workbench_skill_read', { ...request, resource: '../outside' }, signal, [
      selected,
    ]),
    /相对路径/,
  );
});

test('an enabled Skill is discoverable without a selected chip and uses one slot across its resources', async (t) => {
  const { createTurnSkillService } = await import('../src/main/task-skills');
  const { mkdtemp, writeFile, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(path.join(tmpdir(), 'athena-skill-service-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'references'));
  await writeFile(path.join(dir, 'SKILL.md'), 'Read the reference.');
  await writeFile(path.join(dir, 'references/name'), 'ORION');
  const entry = (
    name: string,
    access: import('../src/shared/skills').SkillAccess,
  ): import('../src/shared/skills').WorkspaceSkill => ({
    libraryId: name,
    name,
    access,
    source: 'athena',
    availability: 'usable',
    diagnostics: [],
    entryPath: path.join(dir, 'SKILL.md'),
    packagePath: dir,
  });
  const enabled = entry('published', 'enabled'),
    other = entry('other', 'enabled'),
    manual = entry('manual', 'manual'),
    off = entry('off', 'disabled'),
    explicit = { ...entry('explicit', 'enabled'), userInvocableOnly: true };
  const controller = new AbortController();
  const call = createTurnSkillService(
    dir,
    [],
    2,
    async () => [enabled, other, manual, off, explicit],
    controller.signal,
  );
  const list = JSON.parse((await call('workbench_skill_list', {})).text).skills.filter(
    (s: { source?: string }) => s.source === 'library',
  ) as { id: string }[];
  assert.deepEqual(
    list.map((s) => s.id),
    ['published', 'other'],
  );
  const use = (id: string, resource = 'SKILL.md') =>
    call('workbench_skill_read', { id, name: id, source: 'library', resource });
  for (const name of ['manual', 'off', 'explicit']) await assert.rejects(use(name));
  await assert.rejects(use('published', 'missing-file'));
  const [first, second] = await Promise.allSettled([use('published'), use('other')]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.equal(JSON.parse((await use('published', 'references/name')).text).content, 'ORION');
  // A package's file names are disclosed only after access is checked.
  await writeFile(
    path.join(dir, 'SKILL.md'),
    '---\nname: published\ndescription: Test guide\n---\nRead references/name.',
  );
  const resources = JSON.parse(
    (await call('workbench_skill_resources', { name: 'published', source: 'library' })).text,
  );
  assert.deepEqual(resources.files, ['SKILL.md', 'references/name']);
  await assert.rejects(call('workbench_skill_resources', { name: 'off', source: 'library' }));
  controller.abort();
  await assert.rejects(use('published'));
});
