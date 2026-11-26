import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, chmod, stat, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { IntegrationLibrary } from '../src/main/integration-library';
import {
  configEntries,
  decodeNative,
  encodeNative,
  nativeLocations,
  type NativeLocation,
} from '../src/main/native-integrations';
import { editNativeConfig } from '../src/main/integration-files';
import { integrationTargets, type McpDefinition } from '../src/shared/integration-library';
import type { AgentId } from '../src/shared/types';

async function setup(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'athena-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'project'),
    home = path.join(root, 'home');
  await mkdir(workspace);
  await mkdir(home);
  const options = {
    home,
    env: {},
    directory: path.join(root, 'profile'),
    encrypt: async (v: string) => Buffer.from(v).toString('base64'),
    decrypt: async (v: string) => Buffer.from(v, 'base64').toString(),
  };
  const library = new IntegrationLibrary(options);
  return {
    root,
    workspace,
    home,
    library,
    options,
    locations: nativeLocations(workspace, home, {}),
  };
}
const command: McpDefinition = {
  transport: 'stdio',
  command: 'node',
  args: ['sample server.cjs', '--serve'],
  env: { LANG: 'en_US' },
};
const http: McpDefinition = {
  transport: 'http',
  url: 'https://example.org/mcp',
  headers: { Authorization: 'Bearer ' + '$' + '{DOCS_TOKEN}' },
};
test('publishes and reads back an independently stored stdio and HTTP definition for every native target and scope', async (t) => {
  const { workspace, library, locations, options } = await setup(t);
  for (const def of [command, http]) {
    const name = 'sample-' + def.transport;
    const id = await library.saveMcp(workspace, { name, scope: 'project', definition: def });
    for (const cli of Object.keys(integrationTargets) as AgentId[])
      for (const scope of ['project', 'user']) {
        const plan = await library.preview(workspace, { id, cli, scope, direction: 'push' });
        assert.ok(plan.changes.length);
        await library.apply(workspace, plan.token);
        const loc = locations.find((l) => l.cli === cli && l.scope === scope)!;
        const raw = configEntries(loc, await readFile(plan.location, 'utf8'))[name];
        assert.deepEqual(decodeNative(cli, raw), def);
      }
    const again = new IntegrationLibrary(options);
    const item = (await again.inventory(workspace, 'mcp')).items.find((x) => x.id === id)!;
    assert.equal(item.bindings.length, 14);
    assert.ok(item.bindings.every((b) => b.status === 'synced'));
  }
});
test('imports native edits, detects two-sided drift, refuses a stale preview and preserves neighboring JSONC', async (t) => {
  const { workspace, library, locations } = await setup(t);
  const location = locations.find((l) => l.cli === 'opencode' && l.scope === 'project')!;
  await writeFile(
    location.file,
    '{\n  // keep this note\n  "theme":"original",\n  "mcp":{"docs":{"type":"remote","url":"https://alpha.example/mcp","enabled":true},"neighbor":{"type":"local","command":["a"]}}\n}',
  );
  const source = (await library.inventory(workspace, 'mcp')).sources.find(
    (x) => x.name === 'docs',
  )!;
  const id = await library.importNative(workspace, {
    source: source.id,
    kind: 'mcp',
    scope: 'project',
  });
  let i = (await library.inventory(workspace, 'mcp')).items[0];
  await library.saveMcp(workspace, {
    id,
    revision: i.revision,
    definition: { ...http, url: 'https://athena.example/mcp' },
  });
  const local = (await readFile(location.file, 'utf8')).replace('alpha.example', 'native.example');
  await writeFile(location.file, local);
  i = (await library.inventory(workspace, 'mcp')).items[0];
  assert.equal(i.bindings[0].status, 'conflict');
  const preview = await library.preview(workspace, {
    id,
    cli: 'opencode',
    scope: 'project',
    direction: 'push',
  });
  assert.equal(preview.conflict, true);
  await writeFile(location.file, local.replace('native.example', 'latest.example'));
  await assert.rejects(library.apply(workspace, preview.token), /变化/);
  const pull = await library.preview(workspace, {
    id,
    cli: 'opencode',
    scope: 'project',
    direction: 'pull',
  });
  await library.apply(workspace, pull.token);
  assert.equal(
    ((await library.editDefinition(workspace, id)) as { url: string }).url,
    'https://latest.example/mcp',
  );
  const remove = await library.preview(workspace, {
    id,
    cli: 'opencode',
    scope: 'project',
    direction: 'remove',
  });
  await library.apply(workspace, remove.token);
  const doc = await readFile(location.file, 'utf8');
  assert.match(doc, /keep this note/);
  assert.match(doc, /"neighbor"/);
  assert.doesNotMatch(doc, /"docs"/);
});
test('whole skill package round-trips including relative references, executable permissions, deletions and changes', async (t) => {
  const { workspace, root, library } = await setup(t);
  const source = path.join(root, 'sample');
  await mkdir(path.join(source, 'references'), { recursive: true });
  await mkdir(path.join(source, 'scripts'));
  await writeFile(
    path.join(source, 'SKILL.md'),
    '---\nname: read-sample\ndescription: Read a sample\n---\nRead references/data.\n',
  );
  await writeFile(path.join(source, 'references/data'), 'v1');
  await writeFile(path.join(source, 'scripts/read'), 'echo hello');
  await chmod(path.join(source, 'scripts/read'), 0o755);
  const id = await library.addSkill(workspace, source, 'project');
  const push = await library.preview(workspace, {
    id,
    cli: 'claude',
    scope: 'project',
    direction: 'push',
  });
  await library.apply(workspace, push.token);
  assert.equal(await readFile(path.join(push.location, 'references/data'), 'utf8'), 'v1');
  assert.ok((await stat(path.join(push.location, 'scripts/read'))).mode & 0o100);
  await writeFile(path.join(push.location, 'references/data'), 'v2');
  await rm(path.join(push.location, 'scripts/read'));
  const pull = await library.preview(workspace, {
    id,
    cli: 'claude',
    scope: 'project',
    direction: 'pull',
  });
  assert.ok(pull.changes.some((c) => c.includes('scripts/read')));
  await library.apply(workspace, pull.token);
  for (const cli of Object.keys(integrationTargets) as AgentId[]) {
    const p = await library.preview(workspace, { id, cli, scope: 'user', direction: 'push' });
    await library.apply(workspace, p.token);
    assert.equal(await readFile(path.join(p.location, 'references/data'), 'utf8'), 'v2');
  }
  await symlink(path.join(root, 'outside'), path.join(source, 'escape'));
  await writeFile(path.join(root, 'outside'), 'private');
  await assert.rejects(library.addSkill(workspace, source, 'user'), /链接/);
});
test('preserves unrelated TOML tables, quoted names, inline maps, multiline strings and JSONC comments', () => {
  const loc = { cli: 'codex', keys: ['mcp_servers'] } as NativeLocation;
  const val = encodeNative('codex', http);
  const examples = [
    'model="x"\n# unrelated\n[other]\ntext="""\n[mcp_servers.docs]\ninside a string\n"""\n[mcp_servers."other.name"]\ncommand="node"\n',
    'mcp_servers={docs={command="old"},z={url="http://other/"}}\n',
    '[mcp_servers]\ndocs={command="old"}\nother={command="keep"}\n',
    '[mcp_servers.docs]\ncommand="old"\n[mcp_servers.docs.env]\nA="x"\n',
  ];
  for (const before of examples) {
    const after = editNativeConfig(loc, before, 'docs', val);
    assert.deepEqual({ ...(configEntries(loc, after).docs as object) }, val);
    if (before.includes('# unrelated')) assert.ok(after.includes('# unrelated'));
    const removed = editNativeConfig(loc, after, 'docs', undefined);
    assert.equal(configEntries(loc, removed).docs, undefined);
  }
});
test('protects credentials, scope, formatted neighbors and native configuration path boundaries', async (t) => {
  const { library, workspace, home, root } = await setup(t);
  const id = await library.saveMcp(workspace, {
    name: 'private',
    scope: 'project',
    definition: { ...http, headers: { Authorization: 'Bearer private-value' } },
  });
  assert.ok(!JSON.stringify(await library.editDefinition(workspace, id)).includes('private-value'));
  assert.ok(
    !(await readFile(path.join(root, 'profile/library.json'), 'utf8')).includes('private-value'),
  );
  await assert.rejects(
    library.preview(workspace, { id, cli: 'codex', scope: 'project', direction: 'push' }),
    /凭据/,
  );
  await assert.rejects(library.editDefinition(home, id), /项目/);
  const id2 = await library.saveMcp(workspace, {
    name: 'safe',
    scope: 'project',
    definition: command,
  });
  const p = await library.preview(workspace, {
    id: id2,
    cli: 'pi',
    scope: 'project',
    direction: 'push',
  });
  await symlink(home, path.join(workspace, '.pi'));
  await assert.rejects(library.apply(workspace, p.token), /符号链接/);
  await assert.rejects(readFile(path.join(home, 'mcp.json')));
});

test('keeps native policies on import and translates only equivalent restrictions', async (t) => {
  const { library, workspace, locations } = await setup(t);
  const src = locations.find((l) => l.cli === 'codex' && l.scope === 'project')!;
  await mkdir(path.dirname(src.file), { recursive: true });
  await writeFile(
    src.file,
    '[mcp_servers.restricted]\nurl="https://docs.example/mcp"\nenabled_tools=["read"]\nstartup_timeout_sec=8\n',
  );
  const source = (await library.inventory(workspace, 'mcp')).sources.find(
    (v) => v.name === 'restricted',
  )!;
  const id = await library.importNative(workspace, {
    kind: 'mcp',
    scope: 'project',
    source: source.id,
  });
  const preview = await library.preview(workspace, {
    id,
    cli: 'kimi',
    scope: 'project',
    direction: 'push',
  });
  await library.apply(workspace, preview.token);
  const entry = JSON.parse(await readFile(preview.location, 'utf8')).mcpServers.restricted;
  assert.deepEqual(entry.enabledTools, ['read']);
  assert.equal(entry.startupTimeoutMs, 8000);
  await assert.rejects(
    library.preview(workspace, { id, cli: 'claude', scope: 'project', direction: 'push' }),
    /无法等价转换/,
  );
});
