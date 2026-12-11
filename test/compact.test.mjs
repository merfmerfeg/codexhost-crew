import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compactExecutor } from '../crew-compact.mjs';
import { launchExecutor, readExecutor, registerExecutor } from '../crew-executors.mjs';
import { crewRoleTaskNames } from '../crew-model.mjs';
import { featureFiles, readJson, writeJson } from '../state.mjs';

const helper = fileURLToPath(new URL('../tools/feature.mjs', import.meta.url));
const execute = promisify(execFile);

// A stub of the public Host CLI, serving `thread list --parent <id> --format json` with
// the delegation rows from the FAKE_CLI_ROWS env var. When FAKE_CLI_PAGES is set, the rows
// are served one page per call and nextCursor is a base64url offset into the pages, so
// pagination through nextCursor is exercised. The row shape mirrors Host 0.40.0's
// DelegationThreadListItem: each row carries the canonical threadId, the deepLink alias,
// harnessId and cwd (no `thread` field).
// A stub of the public Host CLI, strictly mirroring the installed 0.40.0 argument contract
// (delegation-cli.ts at the pinned Host commit): `delegate start` accepts no positionals and
// only the listed options; `thread send` takes the thread positionally and rejects `--thread`;
// `thread list` accepts no positionals. Unknown options fail with the CLI's error shape and
// exit 1. Every invocation is appended to FAKE_CLI_CALLS_FILE (JSONL) so tests can assert the
// exact argument vector sent to the Host. FAKE_CLI_START_DELAY_MS simulates an in-flight
// launch for the competing-dispatch regression; FAKE_CLI_START_WATCH_STATE and
// FAKE_CLI_SEND_WATCH_STATE select the returned watch state.
const STUB_CLI = `
import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const command = args[0];
const sub = args[1];
// Parse options with their values and the positionals, mirroring the installed CLI's
// argument parser so option values are not mistaken for positional arguments.
const options = {};
const positionals = [];
for (let i = 2; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
      options[a] = args[i + 1];
      i++;
    } else {
      options[a] = true;
    }
  } else {
    positionals.push(a);
  }
}
const arg = (name) => options[name] === true ? undefined : options[name];

function record() {
  const taskFile = arg('--task-file');
  const basePromptFile = arg('--base-instructions-file');
  const baseInstructions = basePromptFile ? readFileSync(basePromptFile, 'utf8') : undefined;
  const task = taskFile ? readFileSync(taskFile, 'utf8').replace(/\\r?\\n$/, '') : arg('--task');
  if (process.env.FAKE_CLI_CALLS_FILE) appendFileSync(process.env.FAKE_CLI_CALLS_FILE, JSON.stringify({ command, sub, args, task, baseInstructions }) + '\\n');
}

function fail(message) {
  console.error(JSON.stringify({ error: { code: 'INVALID_ARGUMENT', message } }));
  process.exit(1);
}

// Faithful watch states from Host 0.40.0 (ThreadWatchResult, or notRegistered).
function watchState(stateName, threadId) {
  if (stateName === 'notRegistered') return { state: 'notRegistered', reason: 'watch registration failed' };
  if (stateName === 'alreadyTerminal') return { state: 'alreadyTerminal', threadId, notifyThreadId: 'coordinator-thread', status: 'completed', timeoutMs: 1740000 };
  if (stateName === 'alreadyNeedsInput') return { state: 'alreadyNeedsInput', threadId, notifyThreadId: 'coordinator-thread', status: 'running', timeoutMs: 1740000 };
  return { state: 'watching', threadId, notifyThreadId: 'coordinator-thread', status: 'running', timeoutMs: 1740000 };
}

if (command === 'delegate' && sub === 'start') {
  const allowed = ['--host', '--harness', '--role', '--task', '--task-file', '--base-instructions-file', '--task-name', '--cwd', '--worktree', '--base', '--model', '--thinking', '--parent-thread', '--request-id', '--watch', '--watch-timeout-ms', '--ref', '--format'];
  for (const option of Object.keys(options)) if (!allowed.includes(option)) fail('Unknown option ' + JSON.stringify(option));
  if (positionals.length > 0) fail('delegate start accepts no positional arguments');
  if (!arg('--harness') && !arg('--role')) fail('--harness or --role, and either --task or --task-file, are required');
  if (!arg('--task') && !arg('--task-file')) fail('--harness or --role, and either --task or --task-file, are required');
  if (arg('--watch') !== undefined && arg('--watch') !== 'true' && arg('--watch') !== 'false') fail('--watch must be true or false');
  record();
  // Faithful DelegationStartResult (full JSON) for a new role thread.
  const receipt = {
    delegationId: 'delegation-1',
    threadId: 'executor-thread',
    turnId: process.env.FAKE_CLI_START_TURN ?? 'turn-1',
    harnessId: arg('--harness'),
    deepLink: 'codex://threads/executor-thread',
    status: 'running',
    cwd: arg('--cwd'),
    parentThreadId: arg('--parent-thread'),
    watch: watchState(process.env.FAKE_CLI_START_WATCH_STATE ?? 'watching', 'executor-thread'),
    next: { read: 'codexhost thread read executor-thread', wait: 'codexhost thread wait executor-thread' },
  };
  if (process.env.FAKE_CLI_START_DELAY_MS) setTimeout(() => console.log(JSON.stringify(receipt)), Number(process.env.FAKE_CLI_START_DELAY_MS));
  else console.log(JSON.stringify(receipt));
} else if (command === 'thread' && sub === 'send') {
  const allowed = ['--host', '--message', '--message-file', '--interrupt', '--steer', '--mailbox', '--watch', '--watch-timeout-ms', '--format'];
  for (const option of Object.keys(options)) if (!allowed.includes(option)) fail('Unknown option ' + JSON.stringify(option));
  if (positionals.length !== 1) fail('thread send requires one Thread identifier');
  const thread = positionals[0];
  if (!arg('--message') && !arg('--message-file')) fail('Thread identifier and either --message or --message-file are required');
  if (arg('--watch') !== undefined && arg('--watch') !== 'true' && arg('--watch') !== 'false') fail('--watch must be true or false');
  record();
  // A simulated Host rejection (e.g. the thread is busy with an active operation) uses the
  // CLI's error shape and exits 1, so the caller sees a failed send with no started turn.
  if (process.env.FAKE_CLI_SEND_ERROR) {
    console.error(JSON.stringify({ error: { code: process.env.FAKE_CLI_SEND_ERROR, message: 'The thread has an active operation' } }));
    process.exit(1);
  }
  // Faithful ThreadSendResult (full JSON) for a follow-up on an existing thread.
  console.log(JSON.stringify({
    threadId: thread,
    turnId: process.env.FAKE_CLI_SEND_TURN ?? 'turn-1',
    harnessId: process.env.FAKE_CLI_HARNESS_ID ?? 'opencode',
    status: 'running',
    watch: watchState(process.env.FAKE_CLI_SEND_WATCH_STATE ?? 'watching', thread),
    next: { read: 'codexhost thread read executor-thread', wait: 'codexhost thread wait executor-thread' },
  }));
} else if (command === 'thread' && sub === 'list') {
  const allowed = ['--host', '--cwd', '--cwd-prefix', '--parent', '--client', '--ref', '--limit', '--cursor', '--sort', '--format'];
  for (const option of Object.keys(options)) if (!allowed.includes(option)) fail('Unknown option ' + JSON.stringify(option));
  if (positionals.length > 0) fail('thread list accepts no positional arguments');
  record();
  const parent = arg('--parent');
  const cursor = arg('--cursor');
  if (parent !== process.env.FAKE_CLI_PARENT) {
    console.log(JSON.stringify({ threads: [], nextCursor: null }));
    process.exit(0);
  }
  const pages = JSON.parse(process.env.FAKE_CLI_PAGES ?? 'null');
  if (pages) {
    const index = cursor ? Number(Buffer.from(cursor, 'base64url').toString()) : 0;
    const page = pages[index] ?? [];
    const nextCursor = index + 1 < pages.length ? Buffer.from(String(index + 1)).toString('base64url') : null;
    console.log(JSON.stringify({ threads: page, nextCursor }));
  } else {
    console.log(JSON.stringify({ threads: JSON.parse(process.env.FAKE_CLI_ROWS ?? '[]'), nextCursor: null }));
  }
} else {
  fail('Unknown delegation command. Run codexhost delegate --help.');
}
`;

// A loopback stand-in for the authenticated local Host client channel. It models one
// executor thread and simulates both the native Codex path (owner "codex") and the
// external harness path (owner "external" with a command catalog and command turn).
// `parent` is the thread that delegated the executor; `cwd` is the executor workspace.
function createFakeHost({ owner, harnessId, commands, busy, busyDuringDiscovery, hostBusy, lostReceipt, failExecute, timeoutExecute, commandItems, initialTurns, completeAfterMs, settleStatus, parent, cwd }) {
  const descriptorToken = randomBytes(32).toString('hex');
  const calls = [];
  const state = {
    threadId: 'executor-thread',
    cwd: cwd ?? 'file:///tmp/fake-workspace',
    parent,
    activeTurnId: null,
    command: null,
    hostBusy: Boolean(hostBusy),
    turns: initialTurns ?? [
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'implement' }] },
    ],
  };
  if (busy) {
    state.activeTurnId = 'turn-active';
    state.turns.unshift({ id: 'turn-active', status: 'inProgress', items: [{ type: 'assistantMessage', itemId: 'a-active', text: 'working' }] });
  }
  const catalog = { commands: commands ?? [{ id: owner === 'codex' ? 'compact' : harnessId + '.compact',
    invocation: '/compact', label: 'Compact', argumentMode: 'none' }] };

  function commandItemsForOption(option, turnId) {
    if (option === true) return [{ type: 'contextCompaction', itemId: 'c-' + turnId, status: 'inProgress' }];
    if (Array.isArray(option)) return option.map((item) => ({ ...item }));
    return [];
  }

  const snapshot = () => ({
    cursor: { epoch: '00000000-0000-0000-0000-000000000000', sequence: 0 },
    activeTurnId: state.activeTurnId,
    ...(state.command && owner === 'external' ? { command: state.command } : {}),
    thread: {
      id: state.threadId, cwd: state.cwd, modelProvider: owner === 'codex' ? 'openai' : 'openai',
      createdAt: 0, updatedAt: 0, recencyAt: null, status: { type: state.activeTurnId ? 'active' : 'idle' }, name: null, preview: null, turns: [],
    },
    turnsPage: { data: state.turns.slice(0, 5), nextCursor: null },
    configuration: {}, queue: { items: [], pausedReason: null }, interactions: [],
  });

  const settle = () => {
    if (!state.command) return;
    state.command.turn.status = settleStatus;
    if (commandItems === true) {
      state.command.turn.items.forEach((item) => { if (item.type === 'contextCompaction') item.status = settleStatus; });
    }
    state.activeTurnId = null;
  };

  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    const send = (status, value) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.method !== 'POST' || request.headers.authorization !== 'Bearer ' + descriptorToken) {
      send(401, { error: { code: -32001, message: 'Unauthorized' } });
      return;
    }
    if (request.url === '/v1/rpc') {
      const { method, params } = body;
      calls.push({ method, params });
      if (method === 'codexhost/thread/inspect') {
        send(200, { result: owner === 'external' ? { owner: 'external', harnessId } : { owner: 'codex', locked: true } });
        return;
      }
      if (method === 'thread/list') {
        // Mirror Host 0.40.0: the client-channel listing is external-only and returns
        // -32601 for a native coordinator parent. Crew must not call this route; the
        // delegation listing comes from the public Host CLI instead.
        send(200, { error: { code: -32601, message: 'Method not found' } });
        return;
      }
      if (method === 'codexhost/thread/commands/inspect') {
        if (busyDuringDiscovery) state.activeTurnId = 'competing-turn';
        send(200, { result: catalog });
        return;
      }
      if (method === 'codexhost/thread/command/execute') {
        if (failExecute) {
          // Generic post-dispatch failure: the harness reports -32073 without a
          // settleable command turn, so the outcome stays uncertain.
          send(200, { error: { code: -32073, message: 'External Harness command failed' } });
          return;
        }
        if (timeoutExecute) {
          // The transport timed out before the Host processed the command.
          request.socket.destroy();
          return;
        }
        if (state.activeTurnId || state.hostBusy) {
          send(200, { error: { code: -32072, message: 'External Thread already has an active operation' } });
          return;
        }
        const turnId = owner === 'codex' ? 'native-compact-' + (state.turns.length + 1) : params.turnId;
        state.activeTurnId = turnId;
        state.command = { name: 'compact', turn: { id: turnId, status: 'inProgress', items: commandItemsForOption(commandItems, turnId) } };
        if (owner === 'codex') state.turns.unshift(state.command.turn);
        if (completeAfterMs > 0) setTimeout(settle, completeAfterMs);
        if (lostReceipt) {
          // Host processed the command but the reply was lost.
          request.socket.destroy();
          return;
        }
        send(200, { result: owner === 'codex' ? { accepted: true } : { accepted: true, turnId } });
        return;
      }
      send(200, { result: null });
      return;
    }
    if (request.url === '/v1/snapshot') {
      send(200, { result: snapshot() });
      return;
    }
    send(404, { error: { code: -32601, message: 'Not found' } });
  });

  return {
    server, calls, state, descriptorToken,
    start: async () => { await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)); },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function createFixture(options = {}) {
  const { featureOverrides, rows, cliPages, ...hostOptions } = options;
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-compact-'));
  const dataDir = path.join(dir, 'host-extension-data', 'big-feature-panel');
  const workspace = path.join(dir, 'project');
  await mkdir(workspace, { recursive: true });
  const feature = {
    runId: 'fixture-run',
    journal: path.join(workspace, 'status.md'),
    workspace,
    crew: { subfeatures: [], subfeatureCoordinators: false },
    ...featureOverrides,
  };
  await writeFile(feature.journal, '# Crew run');
  // The bound feature file where the Host keeps the coordinator's run; the CLI helper
  // reads it by the caller thread.
  await writeJson(path.join(dataDir, 'chats', 'coordinator-thread', 'feature.json'), feature);
  const parent = hostOptions.parent ?? 'coordinator-thread';
  const hostRows = (typeof rows === 'function' ? rows(workspace) : rows) ?? [{
    threadId: 'executor-thread',
    deepLink: 'codex://threads/executor-thread',
    harnessId: hostOptions.harnessId,
    cwd: hostOptions.cwd ?? workspace,
    status: 'completed',
    parentThreadId: parent,
  }];
  const hostPages = typeof cliPages === 'function' ? cliPages(workspace) : cliPages;
  // Stub the public Host CLI (`thread list --parent`) with the delegation rows. The
  // client-channel `thread/list` route is unavailable to the coordinator (the fake host
  // returns -32601), so the parent lookup must go through the CLI.
  const stubPath = path.join(dir, 'host-cli-stub.mjs');
  await writeFile(stubPath, STUB_CLI);
  process.env.CODEXHOST_CLI_PATH = stubPath;
  process.env.FAKE_CLI_PARENT = parent;
  process.env.FAKE_CLI_ROWS = JSON.stringify(hostRows);
  if (hostPages) process.env.FAKE_CLI_PAGES = JSON.stringify(hostPages); else delete process.env.FAKE_CLI_PAGES;
  // Every stub CLI invocation is appended to this file so tests can assert the exact
  // argument vector sent to the Host.
  const callsFile = path.join(dir, 'host-cli-calls.jsonl');
  process.env.FAKE_CLI_CALLS_FILE = callsFile;
  const host = createFakeHost({ workspace, cwd: workspace, ...hostOptions });
  await host.start();
  await mkdir(path.join(dir, 'client-hosts'), { recursive: true });
  await writeFile(path.join(dir, 'client-hosts', 'host-' + process.pid + '.json'), JSON.stringify({
    version: 1, owner: 'service', pid: process.pid, port: host.server.address().port, token: host.descriptorToken, startedAt: Date.now(),
  }));
  return {
    dir, dataDir, workspace, feature, host, callsFile,
    close: async () => {
      await host.close();
      await rm(dir, { recursive: true, force: true });
      delete process.env.CODEXHOST_CLI_PATH;
      delete process.env.FAKE_CLI_PARENT;
      delete process.env.FAKE_CLI_ROWS;
      delete process.env.FAKE_CLI_PAGES;
      delete process.env.FAKE_CLI_CALLS_FILE;
    },
  };
}

// Reads the recorded CLI invocations (JSONL) for a fixture.
async function readCalls(fixture) {
  try {
    const text = await readFile(fixture.callsFile, 'utf8');
    return text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

// Registers an executor for the fixture using the full Host receipt shape. Defaults mirror
// the single-turn fixture so the assignment turn is the last completed turn. A follow-up
// receipt (no parentThreadId) models a `thread send` on an already-registered thread.
async function registerExecutorIn(fixture, threadId, harness, cwd, { role = 'developer', stage = 'development', parent = 'coordinator-thread', assignmentTurnId = 'turn-1', followUp = false, receiptOverrides = {} } = {}) {
  const receipt = {
    threadId,
    turnId: assignmentTurnId,
    harnessId: harness,
    cwd,
    ...(followUp ? {} : { parentThreadId: parent }),
    ...receiptOverrides,
  };
  await registerExecutor(fixture.feature, { receipt, role, stage, parent });
}

// A run plan with the stage-to-role mapping and the selected harness/model/thinking, used to
// exercise the Crew-owned dispatch path (launchExecutor). The developer role is assigned to
// both Development and Cleanup so the same role can move between stages.
function launchCrew() {
  return {
    subfeatures: [],
    subfeatureCoordinators: false,
    stages: [
      { id: 'development', role: 'developer' },
      { id: 'review', role: 'reviewer' },
      { id: 'cleanup', role: 'developer' },
    ],
    enabledRoles: ['developer', 'reviewer'],
    team: {
      developer: { harness: 'opencode', model: 'gpt-5', thinking: 'none' },
      reviewer: { harness: 'claude-code', model: 'claude-sonnet', thinking: 'none' },
    },
  };
}

function gatePath(fixture, threadId) {
  return path.join(path.dirname(fixture.feature.journal), 'crew-state', fixture.feature.runId, 'compact', threadId, '.admission');
}

// Returns the pid of a process that has exited, so it can be recorded as a dead holder.
async function deadPid() {
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)']);
    child.on('close', () => resolve(child.pid));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Waits until a file exists, so a test can synchronize with a process that writes it.
async function waitForFile(file, timeoutMs = 5_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      await readFile(file);
      return;
    } catch {
      await sleep(50);
    }
  }
  throw new Error('The file was not created in time: ' + file);
}

function executeCalls(host) {
  return host.calls.filter((call) => call.method === 'codexhost/thread/command/execute');
}

function compactRecordPath(fixture, threadId, boundary) {
  return path.join(path.dirname(fixture.feature.journal), 'crew-state', fixture.feature.runId, 'compact', threadId, boundary + '.json');
}

async function readCompactRecord(fixture, threadId, boundary) {
  return await readJson(compactRecordPath(fixture, threadId, boundary));
}

test('native Codex compacts and recovers a lost receipt from its standalone checkpoint', async () => {
  const fixture = await createFixture({ owner: 'codex', harnessId: 'codex', completeAfterMs: 40, lostReceipt: true,
    commandItems: [{ id: 'checkpoint', type: 'contextCompaction' }], settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'codex', fixture.workspace);
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(result.turnId, fixture.host.state.turns[0].id);
    assert.deepEqual(executeCalls(fixture.host).map(({ params }) => params), [{ threadId: 'executor-thread', commandId: 'compact' }]);
    assert.deepEqual(await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000), result);
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('native Codex skips compaction if a turn begins during command discovery', async () => {
  const fixture = await createFixture({ owner: 'codex', harnessId: 'codex', busyDuringDiscovery: true, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'codex', fixture.workspace);
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'busy');
    assert.equal(executeCalls(fixture.host).length, 0);
    assert.equal(fixture.host.state.activeTurnId, 'competing-turn');
  } finally {
    await fixture.close();
  }
});

test('external compaction completes with attributable evidence', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(result.threadId, 'executor-thread');
    assert.equal(executeCalls(fixture.host).length, 1);
    assert.equal(fixture.host.state.command.turn.status, 'completed');
  } finally {
    await fixture.close();
  }
});

test('external command settlement without compaction evidence is a no-op', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'antigravity', commandItems: false, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'no-op');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('lost receipt still reconciles via the preassigned turn id', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', lostReceipt: true, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('busy executor is reported busy without dispatching', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', busy: true, completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'busy');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('host busy rejection is definitive and retryable', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', hostBusy: true, commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const first = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(first.status, 'busy');
    fixture.host.state.hostBusy = false;
    const second = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(second.status, 'completed');
    // The busy rejection released the reservation, so the retry is a fresh (single)
    // successful dispatch — the rejected attempt did not leave a duplicate record.
    assert.equal(executeCalls(fixture.host).length, 2);
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'completed');
  } finally {
    await fixture.close();
  }
});

test('unsupported harness reports unsupported without dispatching', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commands: [], completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'unsupported');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('non-member executor is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    // No executor registered for this thread.
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /not a recorded role/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('executor harness mismatch is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    // Registered with a different harness than the Host reports for this thread.
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /does not match the Host record/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('coordinator thread is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'coordinator-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'coordinator-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /coordinator thread cannot be compacted/);
  } finally {
    await fixture.close();
  }
});

test('fabricated boundary is rejected without dispatching', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'no-such-turn', fixture.dataDir, 'coordinator-thread', 3000), /not a completed turn/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('stale boundary is rejected without dispatching', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'second' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'implement' }] },
    ] });
  try {
    // The assignment turn is turn-1, but turn-2 completed after it, so the boundary is stale.
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /The boundary is stale/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('the same boundary is idempotent and not resubmitted', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const first = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(first.status, 'completed');
    const second = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(second.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('subfeature coordinators are rejected even when registered as executors', async () => {
  const fixture = await createFixture({
    owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: { subfeatures: ['alpha'], subfeatureCoordinators: true } },
  });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // Record the executor thread as the coordinator of subfeature part 1.
    await writeJson(path.join(fixture.workspace, 'crew-state', fixture.feature.runId, '1', 'coordinator.json'), { thread: 'executor-thread' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /Subfeature coordinators cannot be compacted/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('concurrent compactions dispatch only once', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const [first, second] = await Promise.all([
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
    ]);
    assert.equal(executeCalls(fixture.host).length, 1);
    assert.ok(['completed', 'uncertain'].includes(first.status));
    assert.ok(['completed', 'uncertain'].includes(second.status));
    // The operation is not lost even if one caller observes it mid-reconciliation.
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'completed');
  } finally {
    await fixture.close();
  }
});

test('an unresolved record left by a crash is reconciled, not resubmitted', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // Simulate a crash after dispatch: a 'dispatched' record remains and the Host has
    // since settled the command turn, so the thread is idle again.
    await writeJson(compactRecordPath(fixture, 'executor-thread', 'turn-1'), {
      runId: 'fixture-run', threadId: 'executor-thread', boundary: 'turn-1',
      commandId: 'opencode.compact', turnId: 'compact-crash', status: 'dispatched', at: new Date().toISOString(), resolvedAt: null,
    });
    fixture.host.state.command = { name: 'compact', turn: { id: 'compact-crash', status: 'completed', items: [{ type: 'contextCompaction', itemId: 'c', status: 'completed' }] } };
    fixture.host.state.activeTurnId = null;
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('corrupt compaction state fails closed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // Corrupt the record for turn-1.
    await mkdir(path.dirname(compactRecordPath(fixture, 'executor-thread', 'turn-1')), { recursive: true });
    await writeFile(compactRecordPath(fixture, 'executor-thread', 'turn-1'), 'not-json{');
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000));
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('generic -32073 is uncertain and the record is kept', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', failExecute: true, completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
    assert.equal(result.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
    // The reservation is kept so a retry reconciles instead of resubmitting.
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'dispatched');
  } finally {
    await fixture.close();
  }
});

test('transport timeout is uncertain and the record is kept', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', timeoutExecute: true, completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
    assert.equal(result.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'dispatched');
  } finally {
    await fixture.close();
  }
});

test('per-boundary history is stable across rounds', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'second' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'implement' }] },
    ] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-2' });
    // Round 1 compacts at the last completed turn (turn-2).
    const first = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(first.status, 'completed');
    assert.equal(first.boundary, 'turn-2');
    // Round 2: a new turn completes; the coordinator re-registers the new assignment turn
    // with a follow-up `thread send` receipt (no parent thread id).
    fixture.host.state.turns.unshift({ id: 'turn-3', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-3', text: 'third' }] });
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-3', followUp: true });
    const second = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(second.status, 'completed');
    assert.equal(second.boundary, 'turn-3');
    // Both boundaries keep their own resolved records (stable history, no overwrite).
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-2'))?.status, 'completed');
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-3'))?.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 2);
  } finally {
    await fixture.close();
  }
});

test('a newer unrelated turn is not used as the boundary', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'unrelated' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'assignment' }] },
    ] });
  try {
    // The assignment turn is turn-1; turn-2 is a newer, unregistered turn.
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000), /The boundary is stale/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a failed assignment turn is not used as the boundary', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'failed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'failed' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'assignment' }] },
    ] });
  try {
    // The assignment turn is the failed turn-2; only the completed turn-1 may be a boundary.
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-2' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000), /not a completed turn/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a non-assignment boundary with no record is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'second' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'assign' }] },
    ] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-2' });
    // turn-1 is completed, but it is neither the recorded assignment turn nor an already
    // compacted boundary, so it cannot be used.
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /not the recorded assignment turn/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a saved terminal result is replayed after the turn leaves the snapshot page', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'assignment' }] },
    ] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const first = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(first.status, 'completed');
    // Age turn-1 off the five-turn page with newer completed turns.
    for (const id of ['turn-2', 'turn-3', 'turn-4', 'turn-5', 'turn-6']) {
      fixture.host.state.turns.unshift({ id, status: 'completed', items: [{ type: 'userMessage', itemId: 'u-' + id, text: id }] });
    }
    // The saved terminal result for the exact key is returned even though turn-1 is
    // no longer visible on the page; no new dispatch is made.
    const second = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(second.status, 'completed');
    assert.equal(second.boundary, 'turn-1');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a distinct boundary cannot dispatch while an older record is unresolved', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    initialTurns: [
      { id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'second' }] },
      { id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-1', text: 'first' }] },
    ] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-2' });
    // A crash left an unresolved record for turn-1; the Host has since settled it.
    await writeJson(compactRecordPath(fixture, 'executor-thread', 'turn-1'), {
      runId: 'fixture-run', threadId: 'executor-thread', boundary: 'turn-1',
      commandId: 'opencode.compact', turnId: 'compact-old', status: 'dispatched', at: new Date().toISOString(), resolvedAt: null,
    });
    fixture.host.state.command = { name: 'compact', turn: { id: 'compact-old', status: 'completed', items: [{ type: 'contextCompaction', itemId: 'c', status: 'completed' }] } };
    fixture.host.state.activeTurnId = null;
    // The new call targets the assignment turn (turn-2), but must first reconcile the
    // older unresolved record for turn-1 instead of dispatching a second operation.
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-2', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(result.boundary, 'turn-1');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a second call cannot dispatch while an older attempt is unresolved', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', failExecute: true, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // First call fails ambiguously and leaves a dispatched (unresolved) record.
    const first = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
    assert.equal(first.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
    // A second call for the same boundary must reconcile, not resubmit.
    const second = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
    assert.equal(second.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('the delegation link and the bare id resolve to one record', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    // Register using the actual delegate-start link shape (codex://threads/<id>).
    await registerExecutorIn(fixture, 'codex://threads/executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // The bare id must resolve to the same recorded executor.
    const executor = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor?.threadId, 'executor-thread');
    // Compacting with the bare id succeeds against the link-registered record.
    const result = await compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a thread not delegated by the recorded parent is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'other-parent' });
  try {
    // Registered under a different parent than the Host reports for this thread.
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /not a delegation of the recorded parent/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a workspace mismatch against the Host record is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread', cwd: '/other/workspace' });
  try {
    // Registered with a workspace that does not match the Host's record for the thread.
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /does not match the Host record/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('an unreadable split-state coordinator file is rejected', async () => {
  const fixture = await createFixture({
    owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: { subfeatures: ['alpha'], subfeatureCoordinators: true } },
  });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // Make the part's ownership file unreadable/corrupt (raw bytes, not JSON).
    const partDir = path.join(fixture.workspace, 'crew-state', fixture.feature.runId, '1');
    await mkdir(partDir, { recursive: true });
    await writeFile(path.join(partDir, 'coordinator.json'), 'corrupt{');
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000));
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a completed checkpoint item is required for completion', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: [{ type: 'contextCompaction', itemId: 'c-1', status: 'completed' }], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('an explicit failed checkpoint item is reported as failed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'antigravity', commandItems: [{ type: 'contextCompaction', itemId: 'c-1', status: 'failed' }], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'failed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a mixed checkpoint set reports failed when any item failed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'antigravity', commandItems: [
    { type: 'contextCompaction', itemId: 'c-1', status: 'failed' },
    { type: 'contextCompaction', itemId: 'c-2', status: 'completed' },
  ], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'failed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a successful checkpoint after a failed one is not masked', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'antigravity', commandItems: [
    { type: 'contextCompaction', itemId: 'c-1', status: 'failed' },
    { type: 'contextCompaction', itemId: 'c-2', status: 'completed' },
  ], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    // The explicit failure is observed, so the result is not masked as completed or no-op.
    assert.equal(result.status, 'failed');
  } finally {
    await fixture.close();
  }
});

// --- Round 4: parent lookup through the public Host CLI -------------------------

test('the delegation listing comes from the Host CLI, not the client channel', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    // The client-channel `thread/list` returns -32601 for the coordinator; the lookup
    // must go through the public Host CLI.
    assert.equal(fixture.host.calls.filter((call) => call.method === 'thread/list').length, 0);
  } finally {
    await fixture.close();
  }
});

test('delegation child pages are followed through nextCursor', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    cliPages: (workspace) => [
      [{ threadId: 'other-child', deepLink: 'codex://threads/other-child', harnessId: 'opencode', cwd: workspace, status: 'completed', parentThreadId: 'coordinator-thread' }],
      [{ threadId: 'executor-thread', deepLink: 'codex://threads/executor-thread', harnessId: 'opencode', cwd: workspace, status: 'completed', parentThreadId: 'coordinator-thread' }],
    ] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a child row without cwd fails closed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    rows: (workspace) => [{ threadId: 'executor-thread', deepLink: 'codex://threads/executor-thread', harnessId: 'opencode', status: 'completed', parentThreadId: 'coordinator-thread' }] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /does not match the Host record/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a child row with a different harness fails closed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    rows: (workspace) => [{ threadId: 'executor-thread', deepLink: 'codex://threads/executor-thread', harnessId: 'antigravity', cwd: workspace, status: 'completed', parentThreadId: 'coordinator-thread' }] });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /does not match the Host record/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

// --- Round 4: eligibility from the full Host receipt ----------------------------

test('a mailbox receipt cannot register an executor', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await assert.rejects(registerExecutor(fixture.feature, {
      receipt: { threadId: 'executor-thread', delivery: 'mailbox' },
      role: 'developer', stage: 'development', parent: 'coordinator-thread',
    }), /no started turn/);
  } finally {
    await fixture.close();
  }
});

test('a receipt without a started turn cannot register an executor', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await assert.rejects(registerExecutor(fixture.feature, {
      receipt: { threadId: 'executor-thread', harnessId: 'opencode', cwd: fixture.workspace, parentThreadId: 'coordinator-thread' },
      role: 'developer', stage: 'development', parent: 'coordinator-thread',
    }), /no started turn id/);
  } finally {
    await fixture.close();
  }
});

test('a launch receipt from another parent cannot register an executor', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    // The receipt's parent is not the calling coordinator, so this receipt cannot
    // authorize the assignment.
    await assert.rejects(registerExecutor(fixture.feature, {
      receipt: { threadId: 'executor-thread', turnId: 'turn-1', harnessId: 'opencode', cwd: fixture.workspace, parentThreadId: 'other-parent' },
      role: 'developer', stage: 'development', parent: 'coordinator-thread',
    }), /not the calling coordinator/);
  } finally {
    await fixture.close();
  }
});

test('a role or stage outside the run plan cannot register an executor', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: { subfeatures: [], subfeatureCoordinators: false, stages: [{ id: 'development', role: 'developer' }] } } });
  try {
    const receipt = { threadId: 'executor-thread', turnId: 'turn-1', harnessId: 'opencode', cwd: fixture.workspace, parentThreadId: 'coordinator-thread' };
    await assert.rejects(registerExecutor(fixture.feature, { receipt, role: 'architect', stage: 'development', parent: 'coordinator-thread' }), /not part of this run/);
    await assert.rejects(registerExecutor(fixture.feature, { receipt, role: 'developer', stage: 'review', parent: 'coordinator-thread' }), /not part of this run/);
    // The authorized role and stage are accepted.
    await registerExecutor(fixture.feature, { receipt, role: 'developer', stage: 'development', parent: 'coordinator-thread' });
    assert.equal((await readExecutor(fixture.feature, 'executor-thread'))?.role, 'developer');
  } finally {
    await fixture.close();
  }
});

test('a follow-up receipt updates the assignment turn', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-3', followUp: true });
    const executor = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor?.assignmentTurnId, 'turn-3');
    assert.equal(executor?.parent, 'coordinator-thread');
    assert.equal(executor?.harness, 'opencode');
  } finally {
    await fixture.close();
  }
});

test('a follow-up receipt for an unregistered thread is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await assert.rejects(registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1', followUp: true }), /not registered by this run/);
  } finally {
    await fixture.close();
  }
});

test('a follow-up receipt with a different role is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    await assert.rejects(registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-2', followUp: true, role: 'architect' }), /does not match the registered executor/);
  } finally {
    await fixture.close();
  }
});

test('a launch receipt without cwd falls back to the run workspace', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    // The launch receipt omits cwd; the run workspace is used and then verified against the Host row.
    await registerExecutor(fixture.feature, {
      receipt: { threadId: 'executor-thread', turnId: 'turn-1', harnessId: 'opencode', parentThreadId: 'coordinator-thread' },
      role: 'developer', stage: 'development', parent: 'coordinator-thread',
    });
    const executor = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor?.cwd, fixture.workspace);
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a launch receipt without cwd fails when the Host workspace differs', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread', cwd: '/other/workspace' });
  try {
    // The launch receipt omits cwd; it falls back to the run workspace, which does not match the Host record.
    await registerExecutor(fixture.feature, {
      receipt: { threadId: 'executor-thread', turnId: 'turn-1', harnessId: 'opencode', parentThreadId: 'coordinator-thread' },
      role: 'developer', stage: 'development', parent: 'coordinator-thread',
    });
    await assert.rejects(compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000), /does not match the Host record/);
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

// --- Round 4: the per-executor admission gate ------------------------------------

test('a partial gate file is reclaimed and the compaction proceeds', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // A partial publication: the gate file exists but is not a complete record.
    await mkdir(path.dirname(gatePath(fixture, 'executor-thread')), { recursive: true });
    await writeFile(gatePath(fixture, 'executor-thread'), '{ "holder": "stale');
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('two reclaimers of a stale gate do not double dispatch', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // A dead holder left the gate behind; two callers try to reclaim it at once.
    const dead = await deadPid();
    await writeJson(gatePath(fixture, 'executor-thread'), { holder: 'stale-holder', pid: dead, at: new Date().toISOString() });
    const [first, second] = await Promise.all([
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
    ]);
    assert.ok(['completed', 'uncertain'].includes(first.status));
    assert.ok(['completed', 'uncertain'].includes(second.status));
    // The stale gate is reclaimed once and the operation is dispatched exactly once.
    assert.equal(executeCalls(fixture.host).length, 1);
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'completed');
  } finally {
    await fixture.close();
  }
});

test('a dead reclaim lock fails closed instead of dispatching', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // A dead holder left both the gate and the reclaim lock behind; ownership is uncertain.
    const dead = await deadPid();
    const dir = path.dirname(gatePath(fixture, 'executor-thread'));
    await writeJson(gatePath(fixture, 'executor-thread'), { holder: 'stale-holder', pid: dead, at: new Date().toISOString() });
    await writeJson(path.join(dir, '.admission.reclaim'), { holder: 'stale-holder', pid: dead, at: new Date().toISOString() });
    const [first, second] = await Promise.all([
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
      compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000),
    ]);
    assert.ok(['uncertain', 'busy'].includes(first.status));
    assert.ok(['uncertain', 'busy'].includes(second.status));
    // With a dead reclaim lock the takeover is not safe, so no new execute is dispatched.
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('a live gate holder yields an explicit busy result instead of a second dispatch', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // A live process holds the gate, simulating another in-flight compact operation.
    await mkdir(path.dirname(gatePath(fixture, 'executor-thread')), { recursive: true });
    const holder = spawn(process.execPath, ['-e',
      'const fs = require("fs"); fs.writeFileSync(process.argv[1], JSON.stringify({ holder: "other", pid: process.pid, at: new Date().toISOString() })); setTimeout(() => {}, 15000);',
      gatePath(fixture, 'executor-thread')]);
    // Wait until the holder has actually written the gate, so the admission check is deterministic.
    await waitForFile(gatePath(fixture, 'executor-thread'));
    process.env.CREW_ADMISSION_WAIT_MARGIN_MS = '1000';
    try {
      const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
      assert.equal(result.status, 'busy');
      assert.equal(executeCalls(fixture.host).length, 0);
    } finally {
      delete process.env.CREW_ADMISSION_WAIT_MARGIN_MS;
      holder.kill();
    }
  } finally {
    await fixture.close();
  }
});

// --- Round 4: command ids and checkpoint evidence --------------------------------

test('an unverified command id is not dispatched', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commands: [{ id: 'other.compact', invocation: '/compact', label: 'Compact', argumentMode: 'none' }], completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'unsupported');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('pending evidence is not resolved as a no-op', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: [{ type: 'contextCompaction', itemId: 'c-1', status: 'inProgress' }], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // The command turn settles, but its checkpoint item is still pending.
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 500);
    assert.equal(result.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
    // The record stays dispatched so a retry reconciles instead of resolving the pending
    // evidence as a no-op or resubmitting the command.
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'dispatched');
  } finally {
    await fixture.close();
  }
});

// --- Round 5: checkpoint evidence precedence and harness-bound command ids ----------

test('a completed item plus a pending item is not reported completed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: [
    { type: 'contextCompaction', itemId: 'c-1', status: 'completed' },
    { type: 'contextCompaction', itemId: 'c-2', status: 'inProgress' },
  ], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // One checkpoint completed while another is still pending: success must be deferred.
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 2000);
    assert.equal(result.status, 'uncertain');
    assert.equal(executeCalls(fixture.host).length, 1);
    assert.equal((await readCompactRecord(fixture, 'executor-thread', 'turn-1'))?.status, 'dispatched');
  } finally {
    await fixture.close();
  }
});

test('a pending item that later fails is reported failed', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'antigravity', commandItems: [
    { type: 'contextCompaction', itemId: 'c-1', status: 'inProgress' },
    { type: 'contextCompaction', itemId: 'c-2', status: 'failed' },
  ], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'antigravity', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // A failed checkpoint takes precedence over a still-pending one.
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 2000);
    assert.equal(result.status, 'failed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('an unsupported harness advertising a recognized command id is not dispatched', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'foobar', commands: [{ id: 'opencode.compact', invocation: '/compact', label: 'Compact', argumentMode: 'none' }], completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'foobar', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    // The command id is recognized, but it does not belong to this harness.
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'unsupported');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

// --- Round 5: Crew-owned dispatch (provenance) ------------------------------------

test('launch-executor records the started turn from the Host receipt', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-from-host';
    try {
      const result = await launchExecutor(fixture.feature, { stage: 'development', task: 'implement the feature', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.resumed, false);
      assert.equal(result.threadId, 'executor-thread');
      assert.equal(result.turnId, 'turn-from-host');
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      // The assignment turn is the one returned by the Host, not one supplied by the caller.
      assert.equal(executor?.assignmentTurnId, 'turn-from-host');
      assert.equal(executor?.role, 'developer');
      assert.equal(executor?.stage, 'development');
      assert.equal(executor?.harness, 'opencode');
      assert.equal(executor?.parent, 'coordinator-thread');
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
  } finally {
    await fixture.close();
  }
});

test('launch-executor derives the role from the saved stage-to-role mapping', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    // A stage not in the plan cannot be dispatched.
    await assert.rejects(launchExecutor(fixture.feature, { stage: 'testing', task: 'test', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace }), /not part of this run/);
    // 'review' is assigned to the reviewer; the developer role cannot register for it.
    await assert.rejects(registerExecutor(fixture.feature, { receipt: { threadId: 'executor-thread', turnId: 'turn-1', harnessId: 'opencode', cwd: fixture.workspace, parentThreadId: 'coordinator-thread' }, role: 'developer', stage: 'review', parent: 'coordinator-thread' }), /does not match the stage assignment/);
  } finally {
    await fixture.close();
  }
});

test('launch-executor follows up the existing role thread and updates the assignment turn', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      const result = await launchExecutor(fixture.feature, { stage: 'development', task: 'second', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.resumed, true);
      assert.equal(result.threadId, 'executor-thread');
      assert.equal(result.turnId, 'turn-2');
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      assert.equal(executor?.assignmentTurnId, 'turn-2');
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
    }
  } finally {
    await fixture.close();
  }
});

test('the same role may move to another stage assigned to that role', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      // Move the developer role from Development to Cleanup (both assigned to the developer).
      const result = await launchExecutor(fixture.feature, { stage: 'cleanup', task: 'cleanup', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.resumed, true);
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      assert.equal(executor?.stage, 'cleanup');
      assert.equal(executor?.role, 'developer');
      assert.equal(executor?.assignmentTurnId, 'turn-2');
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
    }
  } finally {
    await fixture.close();
  }
});

test('the packaged helper launches, follows up and compacts end to end', async () => {
  const crew = launchCrew();
  const rolePrompt = 'Developer instructions.\nKeep project constraints. ';
  const stagePrompt = '  Development instructions.\nUse the agreed checks.';
  crew.roles = [{ id: 'developer', prompt: rolePrompt }];
  crew.stages[0].prompt = stagePrompt;
  crew.stages[2].prompt = 'Cleanup instructions to read when planning the assignment.';
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew } });
  try {
    const env = { ...process.env, CODEXHOST_DATA_DIR: fixture.dir, CODEXHOST_THREAD_ID: 'coordinator-thread' };
    // Launch path: the coordinator dispatches the role for the selected stage; the helper
    // starts the thread through the Host CLI and records the started turn.
    const task = 'Implement the feature.\n';
    const launchArgs = [helper, 'launch-executor', '--stage', 'development', '--task', task];
    const launched = await execute(process.execPath, launchArgs, { env });
    const launchedResult = JSON.parse(String(launched.stdout));
    assert.equal(launchedResult.threadId, 'executor-thread');
    assert.equal(launchedResult.resumed, false);
    assert.equal(launchedResult.turnId, 'turn-1');
    // The Host watch object and status are returned with the started receipt.
    assert.equal(launchedResult.status, 'running');
    assert.equal(launchedResult.watch?.state, 'watching');
    const retry = await execute(process.execPath, [...launchArgs, '--short-base-prompt'], { env });
    assert.deepEqual(JSON.parse(String(retry.stdout)), launchedResult);
    assert.equal(executeCalls(fixture.host).length, 0);
    // An ordinary Host message adds context, without invoking the assignment helper.
    const note = 'One more constraint for the current work.';
    await execute(process.execPath, [process.env.CODEXHOST_CLI_PATH, 'thread', 'send', 'executor-thread', '--message', note,
      '--watch', 'true', '--format', 'json'], { env: { ...env, FAKE_CLI_SEND_TURN: 'info-turn' } });
    fixture.host.state.turns.unshift({ id: 'info-turn', status: 'completed', items: [{ type: 'userMessage', itemId: 'info', text: note }] });
    assert.equal(executeCalls(fixture.host).length, 0);

    const followed = await execute(process.execPath, [helper, 'launch-executor', '--stage', 'development', '--task', 'follow up'], { env: { ...env, FAKE_CLI_SEND_TURN: 'turn-2' } });
    const followedResult = JSON.parse(String(followed.stdout));
    assert.equal(followedResult.threadId, 'executor-thread');
    assert.equal(followedResult.resumed, true);
    assert.equal(followedResult.turnId, 'turn-2');
    assert.equal(followedResult.status, 'running');
    assert.equal(followedResult.watch?.state, 'watching');
    assert.equal(followedResult.compaction.status, 'completed');
    assert.equal(followedResult.compaction.boundary, 'info-turn');
    assert.equal(executeCalls(fixture.host).length, 1);
    fixture.host.state.turns.unshift({ id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', itemId: 'u-2', text: 'second' }] });

    const cleanupTask = 'Preserve the test report and remove the temporary fixture.';
    const cleaned = await execute(process.execPath, [helper, 'launch-executor', '--stage', 'cleanup', '--task', cleanupTask], {
      env: { ...env, FAKE_CLI_SEND_TURN: 'turn-3' },
    });
    const cleanup = JSON.parse(String(cleaned.stdout));
    assert.equal(cleanup.threadId, launchedResult.threadId);
    assert.equal(cleanup.compaction.status, 'completed');
    assert.equal(cleanup.compaction.boundary, 'turn-2');
    assert.equal(executeCalls(fixture.host).length, 2);

    const calls = await readCalls(fixture);
    const starts = calls.filter(({ command, sub }) => command === 'delegate' && sub === 'start');
    const sends = calls.filter(({ command, sub }) => command === 'thread' && sub === 'send');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].task, [rolePrompt, stagePrompt, task].join('\n\n'));
    assert.match(starts[0].baseInstructions, /^Work within the scope of your assignment,/);
    assert.deepEqual(sends.map(({ args }) => args[args.indexOf('--message') + 1]), [note, 'follow up', cleanupTask]);
  } finally {
    await fixture.close();
  }
});

test('the assignment gate is held until the task dispatch finishes', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true,
    completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  const firstDispatch = Promise.withResolvers();
  const allowDispatch = Promise.withResolvers();
  let first, second;
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'opencode', fixture.workspace);
    function assign(afterCompaction) {
      return compactExecutor(fixture.feature, 'executor-thread', undefined, fixture.dataDir, 'coordinator-thread',
        3000, { afterCompaction });
    }
    first = assign(async (compaction) => {
      firstDispatch.resolve();
      await allowDispatch.promise;
      fixture.host.state.turns.unshift({ id: 'next-turn', status: 'completed', items: [{ type: 'userMessage', id: 'next-task' }] });
      return compaction;
    });
    await Promise.race([firstDispatch.promise, first]);
    second = assign((compaction) => compaction);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(executeCalls(fixture.host).length, 1);
    allowDispatch.resolve();
    assert.equal((await first).boundary, 'turn-1');
    assert.equal((await second).boundary, 'next-turn');
    assert.equal(executeCalls(fixture.host).length, 2);
  } finally {
    allowDispatch.resolve();
    await Promise.allSettled([first, second]);
    await fixture.close();
  }
});

test('subfeature assignments compact the Codex executor and skip empty history', async () => {
  const crew = launchCrew();
  crew.split = true;
  crew.subfeatureCoordinators = true;
  crew.subfeatures = ['First part'];
  crew.stages[0].group = 'each';
  crew.team.developer = { harness: 'codex', model: 'gpt-6.2-sol' };
  const fixture = await createFixture({ owner: 'codex', harnessId: 'codex', parent: 'part-coordinator', initialTurns: [],
    commandItems: [{ id: 'checkpoint', type: 'contextCompaction' }], completeAfterMs: 40, settleStatus: 'completed',
    featureOverrides: { crew } });
  try {
    const directory = path.join(fixture.workspace, 'crew-state', fixture.feature.runId, '1');
    await writeJson(path.join(directory, 'assignment.json'), { requestId: 'part-request', workspace: fixture.workspace, brief: 'Work on the first part.' });
    await writeJson(path.join(directory, 'coordinator.json'), { thread: 'part-coordinator' });
    const env = { ...process.env, CODEXHOST_DATA_DIR: fixture.dir, CODEXHOST_THREAD_ID: 'part-coordinator', FAKE_CLI_HARNESS_ID: 'codex' };
    async function assign(task, turnId) {
      const { stdout } = await execute(process.execPath, [helper, 'launch-executor', '--thread', 'coordinator-thread',
        '--subfeature', '1', '--stage', '1/development', '--task', task], { env: { ...env, FAKE_CLI_SEND_TURN: turnId } });
      return JSON.parse(String(stdout));
    }

    assert.equal((await assign('first', 'turn-1')).turnId, 'turn-1');
    const empty = await assign('follow up with still-empty history', 'turn-2');
    assert.equal(empty.compaction.status, 'empty');
    assert.equal(executeCalls(fixture.host).length, 0);

    fixture.host.state.turns.unshift({ id: 'turn-2', status: 'completed', items: [{ type: 'userMessage', id: 'user-2' }] });
    fixture.host.state.activeTurnId = 'other-active-turn';
    const busy = await assign('continue after the other turn', 'turn-3');
    assert.equal(busy.status, 'busy');
    assert.equal(busy.turnId, null);
    assert.equal(executeCalls(fixture.host).length, 0);

    fixture.host.state.activeTurnId = null;
    const next = await assign('continue after the other turn', 'turn-3');
    assert.equal(next.turnId, 'turn-3');
    assert.equal(next.compaction.status, 'completed');
    assert.equal(next.compaction.boundary, 'turn-2');
    const calls = await readCalls(fixture);
    const start = calls.find(({ command, sub }) => command === 'delegate' && sub === 'start');
    assert.match(start.baseInstructions, /^Work within the scope of your assignment,/);
    const sends = calls.filter(({ command, sub }) => command === 'thread' && sub === 'send');
    assert.equal(sends.length, 2);
    assert.equal(executeCalls(fixture.host).length, 1);
    const record = await readJson(path.join(directory, 'executors', 'executor-thread.json'));
    assert.equal(record.parent, 'part-coordinator');
    assert.equal(record.stage, '1/development');
  } finally {
    await fixture.close();
  }
});

test('free-form register-executor is no longer a command', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    const env = { ...process.env, CODEXHOST_DATA_DIR: fixture.dir, CODEXHOST_THREAD_ID: 'coordinator-thread' };
    let error;
    try {
      await execute(process.execPath, [helper, 'register-executor'], { env });
    } catch (e) {
      error = e;
    }
    // The free-form command is gone from the CLI; the error points to the Crew-owned command.
    assert.equal(error?.code, 1);
    assert.match(String(error?.stderr), /launch-executor/);
  } finally {
    await fixture.close();
  }
});

test('launch-executor passes --workspace through to the Host on the packaged helper', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    const childWorkspace = path.join(fixture.workspace, 'child-worktree');
    await mkdir(childWorkspace, { recursive: true });
    const env = { ...process.env, CODEXHOST_DATA_DIR: fixture.dir, CODEXHOST_THREAD_ID: 'coordinator-thread' };
    const launched = await execute(process.execPath, [helper, 'launch-executor', '--stage', 'development', '--task', 'implement the feature', '--workspace', childWorkspace], { env });
    const launchedResult = JSON.parse(String(launched.stdout));
    assert.equal(launchedResult.threadId, 'executor-thread');
    assert.equal(launchedResult.resumed, false);
    const calls = await readCalls(fixture);
    const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].args[starts[0].args.indexOf('--cwd') + 1], await realpath(childWorkspace));
  } finally {
    await fixture.close();
  }
});

// --- Round 6: dispatch contract against the installed Host CLI -------------------

test('thread send uses the positional thread id, and the old --thread form is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'second', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
    }
    const calls = await readCalls(fixture);
    const sends = calls.filter((c) => c.command === 'thread' && c.sub === 'send');
    assert.equal(sends.length, 1);
    // The installed CLI takes the thread positionally; --thread is not a valid option.
    assert.deepEqual(sends[0].args, ['thread', 'send', 'executor-thread', '--message', 'second', '--watch', 'true', '--format', 'json']);
    // The stub rejects the old --thread form the same way the installed CLI does.
    const stubPath = path.join(fixture.dir, 'host-cli-stub.mjs');
    let error;
    try {
      await execute(process.execPath, [stubPath, 'thread', 'send', '--thread', 'executor-thread', '--message', 'hi', '--watch', 'true', '--format', 'json'], { env: { ...process.env, FAKE_CLI_CALLS_FILE: fixture.callsFile } });
    } catch (e) {
      error = e;
    }
    assert.equal(error?.code, 1);
    assert.match(String(error?.stderr), /Unknown option \\"--thread\\"/);
  } finally {
    await fixture.close();
  }
});

test('launch-executor submits the short base prompt once, separate from assignments', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    const input = { stage: 'development', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace };
    await launchExecutor(fixture.feature, { ...input, task: 'first' });
    await launchExecutor(fixture.feature, { ...input, task: 'second' });
    const [start, send] = (await readCalls(fixture)).filter(({ command }) => command === 'delegate' || command === 'thread');
    assert.equal(start.task, 'first');
    assert.equal(start.baseInstructions, 'Work within the scope of your assignment, follow the project rules, verify the result, and return a report with evidence.');
    assert.equal(send.sub, 'send');
    assert.equal(send.baseInstructions, undefined);
  } finally {
    await fixture.close();
  }
});

test('launch-executor passes the saved model, thinking, and workspace', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
    const calls = await readCalls(fixture);
    const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
    assert.equal(starts.length, 1);
    const resolvedWorkspace = await realpath(fixture.workspace);
    const roleTaskName = (crewRoleTaskNames(fixture.feature.crew) ?? {}).developer;
    const taskFile = starts[0].args[starts[0].args.indexOf('--task-file') + 1];
    const basePromptFile = starts[0].args[starts[0].args.indexOf('--base-instructions-file') + 1];
    assert.equal(starts[0].task, 'first');
    await assert.rejects(readFile(taskFile), { code: 'ENOENT' });
    await assert.rejects(readFile(basePromptFile), { code: 'ENOENT' });
    assert.deepEqual(starts[0].args, [
      'delegate', 'start',
      '--harness', 'opencode',
      '--parent-thread', 'coordinator-thread',
      '--cwd', resolvedWorkspace,
      '--task-name', roleTaskName,
      '--task-file', taskFile,
      '--base-instructions-file', basePromptFile,
      '--model', 'gpt-5',
      '--thinking', 'none',
      '--request-id', 'crew-fixture-run-developer',
      '--watch', 'true',
      '--format', 'json',
    ]);
  } finally {
    await fixture.close();
  }
});

test('launch-executor accepts a validated separate executor workspace', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    const childWorkspace = path.join(fixture.dir, 'child-worktree');
    await mkdir(childWorkspace, { recursive: true });
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: childWorkspace });
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
    }
    const resolvedChild = await realpath(childWorkspace);
    const executor = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor?.cwd, resolvedChild);
    // The first launch sent the child worktree as the exact --cwd.
    const calls = await readCalls(fixture);
    const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
    assert.equal(starts.length, 1);
    assert.equal(starts[0].args[starts[0].args.indexOf('--cwd') + 1], resolvedChild);
    // Rework preserves the assigned checkout even when a different workspace is passed.
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      await launchExecutor(fixture.feature, { stage: 'development', task: 'second', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
    }
    const executor2 = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor2?.cwd, resolvedChild);
    const allCalls = await readCalls(fixture);
    const sends = allCalls.filter((c) => c.command === 'thread' && c.sub === 'send');
    assert.equal(sends.length, 1);
    assert.equal(sends[0].args[0], 'thread');
    assert.equal(sends[0].args[1], 'send');
    assert.equal(sends[0].args[2], 'executor-thread');
  } finally {
    await fixture.close();
  }
});

test('an invalid --workspace is rejected before any dispatch', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    await assert.rejects(launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: path.join(fixture.dir, 'does-not-exist') }), /workspace must be a directory/);
    assert.equal((await readCalls(fixture)).length, 0);
  } finally {
    await fixture.close();
  }
});

test('launch-executor returns the Host watch state and status', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    process.env.FAKE_CLI_START_WATCH_STATE = 'alreadyTerminal';
    try {
      const result = await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.resumed, false);
      assert.equal(result.status, 'running');
      assert.equal(result.watch?.state, 'alreadyTerminal');
      // The receipt (with the watch state) is persisted on the record.
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      assert.equal(executor?.receipt?.watch?.state, 'alreadyTerminal');
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
      delete process.env.FAKE_CLI_START_WATCH_STATE;
    }
    // A follow-up can report a watch that was not registered.
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    process.env.FAKE_CLI_SEND_WATCH_STATE = 'notRegistered';
    try {
      const result = await launchExecutor(fixture.feature, { stage: 'development', task: 'second', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.resumed, true);
      assert.equal(result.watch?.state, 'notRegistered');
      assert.equal(result.watch?.reason, 'watch registration failed');
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
      delete process.env.FAKE_CLI_SEND_WATCH_STATE;
    }
  } finally {
    await fixture.close();
  }
});

test('claude-code harness with claude.compact is compacted', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'claude-code', commandItems: true, commands: [{ id: 'claude.compact', invocation: '/compact', label: 'Compact', argumentMode: 'none' }], completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'claude-code', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'completed');
    assert.equal(executeCalls(fixture.host).length, 1);
  } finally {
    await fixture.close();
  }
});

test('a harness that is not claude-code is unsupported even with claude.compact', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'claude', commands: [{ id: 'claude.compact', invocation: '/compact', label: 'Compact', argumentMode: 'none' }], completeAfterMs: 40, parent: 'coordinator-thread' });
  try {
    await registerExecutorIn(fixture, 'executor-thread', 'claude', fixture.workspace, { parent: 'coordinator-thread', assignmentTurnId: 'turn-1' });
    const result = await compactExecutor(fixture.feature, 'executor-thread', 'turn-1', fixture.dataDir, 'coordinator-thread', 3000);
    assert.equal(result.status, 'unsupported');
    assert.equal(executeCalls(fixture.host).length, 0);
  } finally {
    await fixture.close();
  }
});

test('competing first launches do not create a second child', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    process.env.FAKE_CLI_START_TURN = 'turn-1';
    process.env.FAKE_CLI_START_DELAY_MS = '500';
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      const p1 = launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      await sleep(150);
      // A competing caller sees the pending reservation and stops; it must not launch.
      await assert.rejects(launchExecutor(fixture.feature, { stage: 'development', task: 'second', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace }), /pending launch/);
      const result = await p1;
      assert.equal(result.resumed, false);
      assert.equal(result.threadId, 'executor-thread');
      // A subsequent call reuses the confirmed thread instead of launching again.
      const result2 = await launchExecutor(fixture.feature, { stage: 'development', task: 'third', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result2.resumed, true);
      const calls = await readCalls(fixture);
      const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
      assert.equal(starts.length, 1);
    } finally {
      delete process.env.FAKE_CLI_START_TURN;
      delete process.env.FAKE_CLI_START_DELAY_MS;
      delete process.env.FAKE_CLI_SEND_TURN;
    }
  } finally {
    await fixture.close();
  }
});

// Writes a confirmed first-launch reservation for the developer role, as left behind by a
// crash between the Host response and the executor registration.
async function writeConfirmedReservation(fixture, overrides = {}) {
  const reservationFile = path.join(path.dirname(fixture.feature.journal), 'crew-state', fixture.feature.runId, 'executors', 'launch', 'developer.json');
  await writeJson(reservationFile, {
    runId: fixture.feature.runId,
    role: 'developer',
    stage: 'development',
    task: 'first',
    parent: 'coordinator-thread',
    workspace: fixture.workspace,
    requestId: 'crew-fixture-run-developer',
    claimId: 'crash-claim',
    at: new Date().toISOString(),
    threadId: 'executor-thread',
    turnId: 'turn-1',
    receipt: {
      threadId: 'executor-thread',
      turnId: 'turn-1',
      harnessId: 'opencode',
      cwd: fixture.workspace,
      parentThreadId: 'coordinator-thread',
      status: 'running',
      watch: { state: 'watching', threadId: 'executor-thread', notifyThreadId: 'coordinator-thread', status: 'running', timeoutMs: 1740000 },
      next: { read: 'x', wait: 'y' },
    },
    ...overrides,
  });
}

test('an exact retry of a confirmed launch returns the saved result without a send', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    await writeConfirmedReservation(fixture);
    // The same stage and task as the confirmed launch: the work already started, so the
    // saved result is returned and no new send is issued.
    const result = await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    assert.equal(result.threadId, 'executor-thread');
    assert.equal(result.resumed, false);
    assert.equal(result.turnId, 'turn-1');
    assert.equal(result.status, 'running');
    assert.equal(result.watch?.state, 'watching');
    // The restored record keeps the original assignment.
    const executor = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor?.role, 'developer');
    assert.equal(executor?.stage, 'development');
    assert.equal(executor?.assignmentTurnId, 'turn-1');
    // A second identical invocation must replay the same saved result: the registry entry
    // now exists, but the work still must not be sent again and the record must be unchanged.
    const result2 = await launchExecutor(fixture.feature, { stage: 'development', task: 'first', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
    assert.equal(result2.threadId, 'executor-thread');
    assert.equal(result2.resumed, false);
    assert.equal(result2.turnId, result.turnId);
    assert.equal(result2.status, result.status);
    assert.equal(result2.watch?.state, result.watch?.state);
    const executor2 = await readExecutor(fixture.feature, 'executor-thread');
    assert.equal(executor2?.stage, 'development');
    assert.equal(executor2?.assignmentTurnId, 'turn-1');
    const calls = await readCalls(fixture);
    const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
    const sends = calls.filter((c) => c.command === 'thread' && c.sub === 'send');
    assert.equal(starts.length, 0);
    assert.equal(sends.length, 0);
  } finally {
    await fixture.close();
  }
});

test('a different stage after a lost launch keeps the original stage when the send is rejected', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    await writeConfirmedReservation(fixture);
    process.env.FAKE_CLI_SEND_ERROR = 'THREAD_BUSY';
    try {
      let error;
      try {
        await launchExecutor(fixture.feature, { stage: 'cleanup', task: 'clean up', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      } catch (e) {
        error = e;
      }
      assert.equal(error?.code, 1);
      assert.match(String(error?.stderr), /THREAD_BUSY/);
      // The restored record keeps the original stage and turn; the rejected assignment never started.
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      assert.equal(executor?.role, 'developer');
      assert.equal(executor?.stage, 'development');
      assert.equal(executor?.assignmentTurnId, 'turn-1');
      const calls = await readCalls(fixture);
      const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
      const sends = calls.filter((c) => c.command === 'thread' && c.sub === 'send');
      assert.equal(starts.length, 0);
      assert.equal(sends.length, 1);
    } finally {
      delete process.env.FAKE_CLI_SEND_ERROR;
    }
  } finally {
    await fixture.close();
  }
});

test('a different stage after a lost launch sends to the recovered child and updates stage and turn together', async () => {
  const fixture = await createFixture({ owner: 'external', harnessId: 'opencode', commandItems: true, completeAfterMs: 40, settleStatus: 'completed', parent: 'coordinator-thread',
    featureOverrides: { crew: launchCrew() } });
  try {
    await writeConfirmedReservation(fixture);
    process.env.FAKE_CLI_SEND_TURN = 'turn-2';
    try {
      const result = await launchExecutor(fixture.feature, { stage: 'cleanup', task: 'clean up', parent: 'coordinator-thread', dataDir: fixture.dataDir, workspace: fixture.workspace });
      assert.equal(result.threadId, 'executor-thread');
      assert.equal(result.resumed, true);
      assert.equal(result.turnId, 'turn-2');
      // The record keeps the recovered role and updates stage and turn together with the new turn.
      const executor = await readExecutor(fixture.feature, 'executor-thread');
      assert.equal(executor?.role, 'developer');
      assert.equal(executor?.stage, 'cleanup');
      assert.equal(executor?.assignmentTurnId, 'turn-2');
      const calls = await readCalls(fixture);
      const starts = calls.filter((c) => c.command === 'delegate' && c.sub === 'start');
      const sends = calls.filter((c) => c.command === 'thread' && c.sub === 'send');
      assert.equal(starts.length, 0);
      assert.equal(sends.length, 1);
      assert.deepEqual(sends[0].args, ['thread', 'send', 'executor-thread', '--message', 'clean up', '--watch', 'true', '--format', 'json']);
    } finally {
      delete process.env.FAKE_CLI_SEND_TURN;
    }
  } finally {
    await fixture.close();
  }
});
