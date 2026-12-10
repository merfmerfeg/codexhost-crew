import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJson } from './state.mjs';

const execute = promisify(execFile);

// Resolve the Host CLI executable. The Host may be invoked as `codexhost` on PATH, via a
// configured path, or as a node script (npm installations ship the delegation CLI as a
// script, selected through CODEXHOST_CLI_PATH or the configured executable).
export async function hostCommand(dataDir, workspace, args) {
  const config = await readJson(path.join(dataDir, 'host-cli.json'));
  const executable = process.env.CODEXHOST_CLI_PATH || config?.executable || 'codexhost';
  const [command, commandArgs] = resolveCliInvocation(executable, config?.node, args);
  const { stdout } = await execute(command, commandArgs, { cwd: workspace, windowsHide: true, timeout: 45_000 });
  return JSON.parse(stdout);
}

// A node-script CLI is invoked as `node <script> <args>`; any other executable is run directly.
function resolveCliInvocation(executable, nodePath, args) {
  if (executable === 'node' || /\.m?js$/i.test(executable)) {
    const node = process.env.CODEXHOST_CLI_NODE_PATH || nodePath || 'node';
    return [node, [executable, ...args]];
  }
  return [executable, args];
}

// List the delegation children of one parent through the public Host CLI, following the
// `nextCursor` pages until the listing is exhausted. Returns the full list of rows. A CLI
// failure or unparseable output is propagated so the caller can fail closed.
export async function listDelegationChildren(dataDir, workspace, parentThreadId, { limit = 100, sort = 'created-desc' } = {}) {
  const rows = [];
  const seen = new Set();
  let cursor = null;
  for (;;) {
    const args = ['thread', 'list', '--parent', parentThreadId, '--limit', String(limit), '--sort', sort, '--format', 'json'];
    if (cursor) args.push('--cursor', cursor);
    const page = await hostCommand(dataDir, workspace, args);
    if (!Array.isArray(page?.threads)) throw new Error('The Host did not return a delegation listing.');
    rows.push(...page.threads);
    const next = page.nextCursor ?? null;
    if (!next) break;
    if (seen.has(next)) throw new Error('The Host returned a repeated delegation cursor.');
    seen.add(next);
    cursor = next;
  }
  return rows;
}
