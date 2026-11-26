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
