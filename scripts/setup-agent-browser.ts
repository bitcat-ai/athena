import { copyFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_BROWSER_VERSION, ensureAgentBrowserBinary } from '../src/main/agent-browser-server';

// Development copy of the pinned official release, verified by SHA-256. Nothing is launched.
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const bundle = process.argv.includes('--bundle');
if (bundle) delete process.env.ATHENA_AGENT_BROWSER_PATH;
const binary = await ensureAgentBrowserBinary(path.resolve('.runtime/agent-browser'));
console.log(`agent-browser ${AGENT_BROWSER_VERSION} verified at:\n${binary}`);
if (bundle) {
  const destination = path.resolve('.runtime/bundled-agent-browser');
  await mkdir(destination, { recursive: true });
  await copyFile(binary, path.join(destination, path.basename(binary)));
}
