import { link, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { listDelegationChildren } from './crew-cli.mjs';
import { localHost } from './crew-host.mjs';
import { readExecutor } from './crew-executors.mjs';
import { allSubfeatureCoordinatorThreads, subfeatureScopeSegments } from './crew-subfeatures.mjs';
import { readJson, threadId, writeJson } from './state.mjs';

// Terminal turn/item statuses the Host projection can report.
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'interrupted', 'succeeded', 'cancelled']);

// Reconciliation wait: how long to watch the thread for the compaction to settle.
const DEFAULT_RECONCILE_TIMEOUT_MS = 30_000;
const RECONCILE_POLL_MS = 1_000;
const ADMISSION_POLL_MS = 500;

// The advertised native compaction invocation on every supported harness.
const COMPACT_INVOCATION = '/compact';

// The compact command id for each verified external harness. The id is bound to the
// executor's harness (itself verified against the Host listing), so an unverified harness
// that advertises a recognized id is never dispatched.
const HARNESS_COMMAND_IDS = new Map([
  ['opencode', 'opencode.compact'],
  // The installed Claude Code adapter reports the harness id `claude-code` and advertises
  // `claude.compact`.
  ['claude-code', 'claude.compact'],
  ['antigravity', 'antigravity.compact'],
]);

// Definite pre-dispatch Host rejections; the command was not started.
const BUSY_CODE = -32072;
const UNSUPPORTED_CODE = -32078;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Normalize a raw status to the outcome vocabulary.
function compactStatus(status) {
  if (status === 'completed' || status === 'succeeded') return 'completed';
  if (status === 'failed') return 'failed';
  if (status === 'interrupted' || status === 'cancelled') return 'interrupted';
  return null;
}

function isTerminal(status) {
  return TERMINAL_STATUSES.has(status);
}

function isCompletedStatus(status) {
  return status === 'completed' || status === 'succeeded';
}

function turnsPage(snapshot) {
  return Array.isArray(snapshot?.turnsPage?.data) ? snapshot.turnsPage.data : [];
}

function threadBusy(snapshot) {
  if (snapshot?.activeTurnId || snapshot?.thread?.status?.type === 'active') return true;
  return turnsPage(snapshot).some((turn) => !isTerminal(turn?.status));
}

// The newest completed (non-failed, non-interrupted) turn on the page.
function lastCompletedTurnId(snapshot) {
  for (const turn of turnsPage(snapshot)) {
    if (isCompletedStatus(turn?.status)) return turn.id;
  }
  return null;
}

function isCompletedTurn(snapshot, turnId) {
  return turnsPage(snapshot).some((turn) => turn?.id === turnId && isCompletedStatus(turn?.status));
}

function compactItems(turn) {
  return (turn?.items ?? []).filter((item) => item?.type === 'contextCompaction');
}

function standaloneCompaction(turn) {
  return compactItems(turn).length > 0 && !turn.items.some((item) => item?.type === 'userMessage');
}

function conversationBoundary(snapshot, records) {
  const commandTurns = new Set(records.map(({ turnId }) => turnId));
  commandTurns.add(snapshot?.command?.turn?.id);
  return turnsPage(snapshot).find((turn) => isTerminal(turn?.status) &&
    !commandTurns.has(turn.id) && !standaloneCompaction(turn))?.id ?? null;
}

function compactDir(feature) {
  if (!feature?.journal) throw new Error('Bind the run before compacting an executor.');
  const scope = subfeatureScopeSegments(feature.subfeaturePath ?? (feature.subfeatureIndex ? String(feature.subfeatureIndex) : null));
  return path.join(path.dirname(feature.journal), 'crew-state', feature.runId, ...scope, 'compact');
}

function compactFile(feature, id, boundary) {
  return path.join(compactDir(feature), id, threadId(boundary) + '.json');
}

// Reads the record for one (thread, boundary). Null when absent; a corrupt record
// throws so a damaged state fails closed rather than admitting a fresh operation.
async function readRecord(feature, threadId, boundary) {
  return await readJson(compactFile(feature, threadId, boundary));
}

async function listRecords(feature, threadId) {
  const directory = path.join(compactDir(feature), threadId);
  let names;
  try {
    names = await readdir(directory);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const records = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const record = await readJson(path.join(directory, name));
    if (record) records.push(record);
  }
  return records;
}

// Atomic claim: writes the reservation and returns the existing record when another
// process already claimed the operation. Reuses the exclusive-create-then-link pattern
// from crew-subfeatures.mjs so concurrent claims serialize.
async function claimRecord(feature, threadId, boundary, record) {
  const file = compactFile(feature, threadId, boundary);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeJson(temp, record);
    try {
      await link(temp, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return await readJson(file);
  } finally {
    await rm(temp, { force: true });
  }
}

function isUnresolved(status) {
  return status === 'reserved' || status === 'dispatched';
}

// Per-executor admission gate. The gate file serializes the unresolved scan and the
// fresh reservation across distinct boundaries and processes, and is held for the whole
// operation so a second caller cannot dispatch while an older attempt is unresolved.
// The holder is a unique id per call; the pid detects a dead holder whose gate is stale.
function gateFile(feature, threadId) {
  return path.join(compactDir(feature), threadId, '.admission');
}

// A second file that serializes the stale-recovery phase. Only one process can be trying
// to take over a dead gate at a time, so a second reclaimer cannot unlink a successor's
// fresh gate. The lock is held only for the duration of a takeover.
function reclaimLockFile(feature, threadId) {
  return path.join(compactDir(feature), threadId, '.admission.reclaim');
}

function pidAlive(pid) {
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

// Publish the gate (or reclaim lock) atomically using the exclusive publication pattern:
// write a complete record to a temp file, then link it into place. The target file is
// therefore either absent or holds a complete record, never a partial one. Returns true
// when this call created the file, false when another process created it first.
async function publishGate(file, holder) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify({ holder, pid: process.pid, at: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 });
    try {
      await link(temp, file);
      return true;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return false;
    }
  } finally {
    await rm(temp, { force: true });
  }
}

// Read a gate file, distinguishing absent, present-but-corrupt, and valid.
async function readGate(file) {
  try {
    const value = await readJson(file);
    return { present: value !== null, value };
  } catch {
    return { present: true, value: null };
  }
}

// Take over a gate that is absent, corrupt, or held by a dead process. The gate is removed
// only after a fresh read confirms it still matches the observed stale holder, and the new
// gate is verified before the caller proceeds, so a successor's live gate is never unlinked.
async function takeOverGate(file, holder) {
  const { present, value } = await readGate(file);
  if (present && value && pidAlive(value.pid)) return false; // a live holder took over
  await rm(file, { force: true });
  if (!await publishGate(file, holder)) return false;
  const after = await readGate(file);
  return after.present && after.value?.holder === holder;
}

// Acquire the serialized reclaim lock. It is itself a gate: a live holder's lock is waited
// on. A dead or corrupt lock is not taken over automatically: the takeover must be
// serialized or fenced before a new execute is allowed, so a blocked recovery is reported
// explicitly instead. Returns 'taken', 'busy' (the wait budget is exceeded while a live
// holder occupies the lock), or 'blocked' (a dead or corrupt lock that cannot be safely
// reclaimed).
async function acquireReclaimLock(lockFile, holder, waitBudget) {
  for (;;) {
    const { present, value } = await readGate(lockFile);
    if (!present) {
      if (await publishGate(lockFile, holder)) return 'taken';
      continue;
    }
    if (value?.holder === holder) return 'taken';
    if (!value || !pidAlive(value.pid)) {
      // A dead or corrupt reclaim lock: refuse to take it over so two callers cannot both
      // reclaim the stale main gate. Report the blocked state for explicit recovery.
      return 'blocked';
    }
    if (Date.now() - new Date(value.at).getTime() > waitBudget) return 'busy';
    await sleep(ADMISSION_POLL_MS);
  }
}

// Acquire the per-executor gate. A dead or corrupt holder is reclaimed under the serialized
// reclaim lock; a live holder is waited on. Returns { taken: true } when this call holds the
// gate, or { taken: false, reason } where reason is 'busy' (a live holder held the gate past
// the wait budget, a definite retry) or 'blocked' (a dead or corrupt reclaim lock that
// cannot be safely reclaimed, an explicit recovery).
async function acquireGate(gate, lockFile, holder, waitBudget) {
  for (;;) {
    const { present, value } = await readGate(gate);
    if (!present) {
      if (await publishGate(gate, holder)) return { taken: true };
      continue;
    }
    if (!value) {
      // Present but corrupt: treat as a stale holder and reclaim under the lock.
      const lock = await acquireReclaimLock(lockFile, holder, waitBudget);
      if (lock !== 'taken') return { taken: false, reason: lock };
      try {
        if (await takeOverGate(gate, holder)) return { taken: true };
      } finally {
        const l = await readGate(lockFile);
        if (l.present && l.value?.holder === holder) await rm(lockFile, { force: true });
      }
      continue;
    }
    if (value.holder === holder) return { taken: true };
    if (pidAlive(value.pid)) {
      if (Date.now() - new Date(value.at).getTime() > waitBudget) return { taken: false, reason: 'busy' };
      await sleep(ADMISSION_POLL_MS);
      continue;
    }
    // Dead holder: serialize the reclaim through the lock, then take over.
    const lock = await acquireReclaimLock(lockFile, holder, waitBudget);
    if (lock !== 'taken') return { taken: false, reason: lock };
    try {
      if (await takeOverGate(gate, holder)) return { taken: true };
    } finally {
      const l = await readGate(lockFile);
      if (l.present && l.value?.holder === holder) await rm(lockFile, { force: true });
    }
    await sleep(ADMISSION_POLL_MS);
  }
}

// Runs `body` under the per-executor admission gate. Returns null when another live
// caller holds the gate past the budget, so the caller can report a definite retry. The
// wait budget is longer than the body's reconcile bound so a legitimate holder always
// finishes before the waiter gives up; tests can shorten the margin via
// CREW_ADMISSION_WAIT_MARGIN_MS.
async function withAdmission(feature, threadId, body, timeoutMs) {
  const gate = gateFile(feature, threadId);
  const lockFile = reclaimLockFile(feature, threadId);
  const holder = randomUUID();
  const waitBudget = timeoutMs + Number(process.env.CREW_ADMISSION_WAIT_MARGIN_MS ?? 10_000);
  const acquired = await acquireGate(gate, lockFile, holder, waitBudget);
  if (!acquired.taken) return acquired.reason; // 'busy' or 'blocked'
  try {
    return await body();
  } finally {
    const { present, value } = await readGate(gate);
    if (present && value?.holder === holder) await rm(gate, { force: true });
  }
}

function outcome(status, id, boundary, turnId) {
  const note =
    status === 'completed' ? 'The executor thread was compacted.'
    : status === 'failed' ? 'The compaction did not complete.'
    : status === 'interrupted' ? 'The compaction was interrupted.'
    : status === 'no-op' ? 'The command settled but no compaction was verified.'
    : status === 'busy' ? 'The executor thread has an active operation; retry at the next idle boundary.'
    : status === 'unsupported' ? 'The executor harness does not support compaction.'
    : status === 'empty' ? 'The executor thread has no completed turns.'
    : 'The compaction outcome is not confirmed yet.';
  return { status, threadId: id, boundary, turnId: turnId ?? null, note };
}

// Verify the terminal result and attributable evidence for the intended external command.
// The precedence for a completed command turn is: a failed item, then an interrupted item,
// then a completed item. While any checkpoint is still pending (non-terminal), success is
// deferred and reconciliation continues, so a pending item can never be masked as completed
// or no-op. A command turn with no compaction item at all is a no-op.
function commandEvidence(snapshot, turnId) {
  const command = snapshot?.command;
  if (!command || command.name !== 'compact' || command.turn?.id !== turnId) return null;
  const status = compactStatus(command.turn?.status);
  if (!status) return null; // the command turn has not settled yet
  if (status === 'failed') return 'failed';
  if (status === 'interrupted') return 'interrupted';
  const items = compactItems(command.turn);
  if (items.some((item) => compactStatus(item.status) === 'failed')) return 'failed';
  if (items.some((item) => compactStatus(item.status) === 'interrupted')) return 'interrupted';
  if (items.some((item) => !isTerminal(item.status))) return null; // pending evidence: keep reconciling
  if (items.some((item) => compactStatus(item.status) === 'completed')) return 'completed';
  if (items.length) return null; // a non-recognized non-terminal item; keep reconciling
  return 'no-op'; // the command settled with no compaction items
}

// Codex acknowledges the command without an ID. Its standalone compaction must
// be the first new turn after the saved history anchor.
function nativeEvidence(snapshot, record) {
  const history = turnsPage(snapshot);
  const anchor = history.findIndex((turn) => turn.id === record.anchorTurnId);
  if (anchor < 1) return null;
  const turn = history[anchor - 1];
  if ((record.turnId && turn.id !== record.turnId) || !standaloneCompaction(turn)) return null;
  const status = compactStatus(turn.status);
  if (!status) return null;
  const items = compactItems(turn);
  if (status === 'failed' || items.some((item) => compactStatus(item.status) === 'failed')) {
    return { status: 'failed', turnId: turn.id };
  }
  if (status === 'interrupted' || items.some((item) => compactStatus(item.status) === 'interrupted')) {
    return { status: 'interrupted', turnId: turn.id };
  }
  if (items.some((item) => item.status != null && !isTerminal(item.status))) return null;
  return { status, turnId: turn.id };
}

async function reconcile(channel, threadId, record, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    let snapshot;
    try {
      snapshot = await channel.snapshot(threadId);
    } catch {
      return null; // the channel dropped; leave the outcome uncertain
    }
    if (record.commandId === 'compact') {
      const evidence = nativeEvidence(snapshot, record);
      if (evidence) return evidence;
    } else {
      const status = commandEvidence(snapshot, record.turnId);
      if (status) return { status, turnId: record.turnId };
    }
    await sleep(RECONCILE_POLL_MS);
  }
  return null;
}

// The recorded subfeature coordinator threads. Unreadable split state fails closed: a
// coordinator that cannot be proved is not admitted.
async function resolveSubfeatureCoordinatorThreads(feature) {
  return allSubfeatureCoordinatorThreads(feature);
}

function normalizeWorkspacePath(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let cleaned = value.trim();
  if (process.platform === 'win32') cleaned = cleaned.replace(/^\\\\\?\\/, '');
  const resolved = path.resolve(cleaned);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

// Verify the recorded parent, workspace, and harness against the Host's public delegation
// listing, so the executor is proven to be a child of the recorded parent with the assigned
// workspace and harness. The public `thread list --parent` CLI is the supported route on
// Host 0.40.0 (the client-channel `thread/list` is external-only and returns -32601 for a
// native coordinator parent). The listing is paginated and returns each child's own cwd and
// harnessId; a missing value fails closed.
async function verifyHostParent(dataDir, workspace, id, executor) {
  const rows = await listDelegationChildren(dataDir, workspace, executor.parent);
  // The full JSON listing rows carry the canonical `threadId` (and a `deepLink` alias);
  // there is no `thread` field, so match the canonical id.
  const row = rows.find((entry) => entry?.threadId && threadId(entry.threadId) === id);
  if (!row) throw new Error('The executor thread is not a delegation of the recorded parent.');
  const hostCwd = normalizeWorkspacePath(row.cwd);
  const expectedCwd = normalizeWorkspacePath(executor.cwd);
  if (!hostCwd || !expectedCwd || hostCwd !== expectedCwd) {
    throw new Error('The executor workspace does not match the Host record.');
  }
  if (typeof row.harnessId !== 'string' || row.harnessId.toLowerCase() !== executor.harness.toLowerCase()) {
    throw new Error('The executor harness does not match the Host record.');
  }
}

// Requests native compaction for one executor thread at a round boundary.
// Returns an explicit outcome: completed, failed, interrupted, no-op, busy,
// unsupported, uncertain or empty. Admission is durable and happens before the RPC,
// serialized under a per-executor gate; completion is verified from attributable
// runtime evidence. The boundary must be the recorded assignment turn.
export async function compactExecutor(feature, executorThread, boundary, dataDir, caller,
  timeoutMs = DEFAULT_RECONCILE_TIMEOUT_MS, { afterCompaction } = {}) {
  const id = threadId(executorThread);
  const coordinatorThread = caller ? threadId(caller) : null;
  if (coordinatorThread === id) throw new Error('The coordinator thread cannot be compacted.');

  // Positive membership: only recorded role threads of this run may be compacted.
  const executor = await readExecutor(feature, id);
  if (!executor || executor.threadId !== id) throw new Error('The executor is not a recorded role of this run.');
  if (!executor.parent || !executor.assignmentTurnId) throw new Error('The executor registration is incomplete; re-register with the parent and assignment turn.');

  if (executor.parent !== coordinatorThread) throw new Error('The executor belongs to a different coordinator.');

  const subfeatureThreads = await resolveSubfeatureCoordinatorThreads(feature);
  if (subfeatureThreads.has(id)) throw new Error('Subfeature coordinators cannot be compacted.');

  const channel = await localHost(dataDir);
  if (!channel) throw new Error('The local Host client channel is unavailable.');

  const finish = (result) => afterCompaction ? afterCompaction(result) : result;
  const inspection = await channel.request('codexhost/thread/inspect', { threadId: id }, 10_000);
  const native = inspection?.owner === 'codex' && executor.harness === 'codex';
  const external = inspection?.owner === 'external' && HARNESS_COMMAND_IDS.has(executor.harness);
  if (!native && !external) return finish(outcome('unsupported', id, null, null));

  // Verify the recorded parent, workspace, and harness against the Host's public
  // delegation listing before any dispatch.
  await verifyHostParent(dataDir, feature.workspace, id, executor);

  // Admit under the per-executor gate: the unresolved scan and the fresh reservation
  // are serialized, so a distinct boundary cannot slip through an unresolved one.
  const compact = async () => {
    // A prior unresolved operation for this executor must be reconciled, never bypassed.
    const records = await listRecords(feature, id);
    const unresolved = records.find((record) => isUnresolved(record?.status));
    if (unresolved) {
      const recovered = await settleRecord(channel, feature, id, unresolved, timeoutMs);
      if (!afterCompaction || recovered.status === 'uncertain') return recovered;
    }

    // The manual command retains its assignment-boundary contract. Automatic
    // dispatch includes any informational turns that followed that assignment.
    let requested = boundary ?? executor.assignmentTurnId;
    if (!afterCompaction) {
      const existing = await readRecord(feature, id, requested);
      if (existing) return outcome(existing.status, id, existing.boundary, existing.turnId);
    }

    const snapshot = await readSnapshot(channel, id);
    if (afterCompaction) {
      if (threadBusy(snapshot)) return outcome('busy', id, requested, null);
      requested = conversationBoundary(snapshot, records);
      if (!requested) return outcome('empty', id, null, null);
      const existing = await readRecord(feature, id, requested);
      if (existing) return outcome(existing.status, id, existing.boundary, existing.turnId);
    } else {
      const lastCompleted = lastCompletedTurnId(snapshot);
      if (!lastCompleted) return outcome('empty', id, null, null);
      if (!isCompletedTurn(snapshot, requested)) throw new Error('The boundary is not a completed turn of the executor.');
      if (requested !== executor.assignmentTurnId) throw new Error('The boundary is not the recorded assignment turn.');
      if (requested !== lastCompleted) throw new Error('The boundary is stale; compact the last completed turn.');
      if (threadBusy(snapshot)) return outcome('busy', id, requested, null);
    }

    const catalog = await channel.request('codexhost/thread/commands/inspect', { threadId: id }, 10_000);
    const expectedCommandId = native ? 'compact' : HARNESS_COMMAND_IDS.get(executor.harness);
    const command = (catalog?.commands ?? []).find((entry) => entry?.invocation === COMPACT_INVOCATION && entry?.id === expectedCommandId);
    if (!command) return outcome('unsupported', id, requested, null);

    const operationId = 'compact-' + randomUUID().replace(/-/g, '');
    const anchorTurnId = turnsPage(snapshot)[0]?.id;
    const record = await claimRecord(feature, id, requested, {
      runId: feature.runId, threadId: id, boundary: requested, commandId: command.id,
      operationId, turnId: native ? null : operationId,
      ...(native ? { anchorTurnId } : {}),
      status: 'reserved', at: new Date().toISOString(), resolvedAt: null,
    });
    if (record?.operationId !== operationId) {
      const evidence = record && await reconcile(channel, id, record, timeoutMs);
      return outcome(evidence?.status ?? 'uncertain', id, requested, evidence?.turnId ?? record?.turnId);
    }

    if (native || afterCompaction) {
      // Host 0.42 cannot enforce an expected-turn condition for native compact.
      // Check again after reserving and immediately before submitting the command.
      let latest;
      try {
        latest = await readSnapshot(channel, id);
      } catch (error) {
        await releaseRecord(feature, id, requested);
        throw error;
      }
      if (threadBusy(latest) || latest.queue?.items?.length || turnsPage(latest)[0]?.id !== anchorTurnId) {
        await releaseRecord(feature, id, requested);
        return outcome('busy', id, requested, null);
      }
    }

    let receipt;
    try {
      receipt = await channel.request('codexhost/thread/command/execute', {
        threadId: id, commandId: command.id, ...(record.turnId ? { turnId: record.turnId } : {}),
      }, 20_000);
    } catch (error) {
      if (error?.code === BUSY_CODE || error?.code === UNSUPPORTED_CODE) {
        await releaseRecord(feature, id, requested);
        return outcome(error.code === BUSY_CODE ? 'busy' : 'unsupported', id, requested, null);
      }
      // Other failures can lose the reply after acceptance. Reconcile the saved operation.
    }

    const dispatched = { ...record, status: 'dispatched', turnId: receipt?.turnId ?? record.turnId };
    await writeJson(compactFile(feature, id, requested), dispatched);
    return await settleRecord(channel, feature, id, dispatched, timeoutMs);
  };
  const admitted = await withAdmission(feature, id, async () => finish(await compact()), timeoutMs);

  // Another live operation holds the gate and the wait budget ran out: the executor has
  // an active operation, so report an explicit busy result with a retryable recovery
  // instead of dispatching again.
  if (admitted === 'busy') return finish(outcome('busy', id, null, null));
  // A dead or corrupt reclaim lock prevented a safe takeover: report the outcome as
  // uncertain so the caller reads the thread and performs explicit recovery, instead of
  // resubmitting.
  if (admitted === 'blocked') return finish(outcome('uncertain', id, null, null));
  return admitted;
}

async function readSnapshot(channel, id) {
  try {
    return await channel.snapshot(id, 10_000);
  } catch (error) {
    throw new Error('The executor thread could not be read.', { cause: error });
  }
}

async function releaseRecord(feature, id, boundary) {
  await rm(compactFile(feature, id, boundary), { force: true });
}

async function settleRecord(channel, feature, id, record, timeoutMs) {
  const evidence = await reconcile(channel, id, record, timeoutMs);
  if (!evidence) return outcome('uncertain', id, record.boundary, record.turnId);
  const current = await readRecord(feature, id, record.boundary);
  if (current && isUnresolved(current.status)) {
    await writeJson(compactFile(feature, id, record.boundary), {
      ...current, ...evidence, resolvedAt: new Date().toISOString(),
    });
  }
  return outcome(evidence.status, id, record.boundary, evidence.turnId);
}
