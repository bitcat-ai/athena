import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { findOrphanChrome, rememberChromeLaunch } from '../src/main/browser-profile';

// The lock is Chrome's own: a link named after the host and the process that hold the profile.
const options = { skip: process.platform !== 'darwin' };
const binary = '/Applications/Fixture.app/Contents/MacOS/Fixture';
const earlier = 'earlier-name.local';

/** A process identifier nothing runs under any more. */
async function ended() {
  const child = spawn(process.execPath, ['-e', '']);
  await once(child, 'exit');
  return child.pid!;
}

async function locked(t: TestContext, host: string, pid: number) {
  const directory = await mkdtemp(path.join(tmpdir(), 'athena-profile-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const profile = path.join(directory, 'agent-browser-profile');
  await mkdir(profile);
  const lock = path.join(profile, 'SingletonLock');
  await symlink(`${host}-${pid}`, lock);
  return { profile, lock, record: profile + '.launch.json' };
}

test('the lock of a Chrome that has ended is left for Chrome to clear', options, async (t) => {
  const pid = await ended();
  const { profile, lock } = await locked(t, hostname(), pid);
  assert.equal(await findOrphanChrome(profile, binary), undefined);
  assert.equal(await readlink(lock), `${hostname()}-${pid}`);
});

test(
  'a lock left under an earlier host name is cleared when this Mac started that Chrome',
  options,
  async (t) => {
    const pid = await ended();
    const { profile, lock } = await locked(t, earlier, pid);
    await rememberChromeLaunch(profile, pid);
    // Chrome refuses to start over a lock that names another host, so it has to go.
    assert.equal(await findOrphanChrome(profile, binary), undefined);
    await assert.rejects(readlink(lock), { code: 'ENOENT' });
  },
);

test(
  'a lock under another host name stays when nothing says this Mac started that Chrome',
  options,
  async (t) => {
    const pid = await ended();
    const { profile, lock } = await locked(t, earlier, pid);
    await assert.rejects(findOrphanChrome(profile, binary), /正在使用/);
    assert.equal(await readlink(lock), `${earlier}-${pid}`);
  },
);

test('a note written on another Mac does not clear the lock', options, async (t) => {
  const pid = await ended();
  const { profile, lock, record } = await locked(t, earlier, pid);
  await rememberChromeLaunch(profile, pid);
  const note = JSON.parse(await readFile(record, 'utf8'));
  assert.equal(note.pid, pid);
  await writeFile(record, JSON.stringify({ ...note, machine: 'another-mac' }));
  await assert.rejects(findOrphanChrome(profile, binary), /正在使用/);
  assert.equal(await readlink(lock), `${earlier}-${pid}`);
});

test('the note of one Chrome does not clear the lock of another', options, async (t) => {
  const pid = await ended();
  const { profile, lock } = await locked(t, earlier, pid);
  await rememberChromeLaunch(profile, await ended());
  await assert.rejects(findOrphanChrome(profile, binary), /正在使用/);
  assert.equal(await readlink(lock), `${earlier}-${pid}`);
});
