import { link, mkdir, mkdtemp, readdir, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { hostCommand } from './crew-cli.mjs';
import { crewMessage } from './crew-messages.mjs';
import { crewRoleTaskNames } from './crew-model.mjs';
import { enabledSharedRoles, subfeatureScopeSegments } from './crew-subfeatures.mjs';
import { readJson, threadId, writeJson } from './state.mjs';

// Per-run executor registry. The coordinator records the role threads it launches so
// compaction can verify positive membership against the Host and the saved run plan.
function executorDir(feature) {
  if (!feature?.journal || !feature.runId) throw new Error('Bind the run before registering executors.');
  const scope = subfeatureScopeSegments(feature.subfeaturePath ?? (feature.subfeatureIndex ? String(feature.subfeatureIndex) : null));
  return path.join(path.dirname(feature.journal), 'crew-state', feature.runId, ...scope, 'executors');
}

function sharedExecutorDir(feature) {
  if (!feature?.journal || !feature.runId) throw new Error('Bind the run before calling a shared role.');
  return path.join(path.dirname(feature.journal), 'crew-state', feature.runId, 'shared-executors');
}

function executorFile(feature, threadId) {
  return path.join(executorDir(feature), threadId + '.json');
}

// Roles and stages the saved run plan authorizes, for validating registration.
function planRoleIds(feature) {
  const plan = feature?.crew;
  const ids = new Set();
  for (const stage of plan?.stages ?? []) if (typeof stage?.role === 'string') ids.add(stage.role);
  for (const role of plan?.enabledRoles ?? []) if (typeof role === 'string') ids.add(role);
  return ids;
}

function planStageIds(feature) {
  const plan = feature?.crew;
  const ids = new Set();
  for (const stage of plan?.stages ?? []) if (typeof stage?.id === 'string') ids.add(stage.id);
  return ids;
}

// The saved stage-to-role mapping is authoritative: the requested role must be the role
// assigned to the requested stage. Returns the stage entry, or throws when the stage is not
// in the plan or its assigned role does not match. When the plan has no stages there is
// nothing to cross-check and the check is a no-op.
function validateStageRole(feature, stage, role) {
  const stages = feature?.crew?.stages ?? [];
  if (!stages.length) return;
  const entry = stages.find((s) => s.id === stage.trim());
  if (!entry) throw new Error('The stage is not part of this run.');
  if (entry.role !== role.trim()) throw new Error('The role does not match the stage assignment.');
}

// All executor records for the run, in a stable order. A corrupt record throws, so a damaged
// registry fails closed instead of admitting an unknown thread.
async function listExecutors(feature) {
  const directory = executorDir(feature);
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

// A role maps to a single thread in a run. Returns that record, or null when the role has
// not been dispatched yet. More than one record is an inconsistent run and fails closed.
async function findExecutorByRole(feature, role) {
  const records = (await listExecutors(feature)).filter((record) => record?.role === role);
  if (records.length > 1) throw new Error('The role has more than one executor thread; this run is inconsistent.');
  return records[0] ?? null;
}

// Records that this thread is a role of the current run. The full Host receipt of the
// launch (`delegate start`) or follow-up (`thread send`) is captured and persisted so the
// assignment identity, stage/role, parent and workspace can be correlated and re-verified.
// A mailbox receipt has no started turn and cannot authorize an assignment.
export async function registerExecutor(feature, { receipt, role, stage, parent }) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw new Error('Provide the full Host receipt of the launch or follow-up.');
  }
  if (receipt.delivery === 'mailbox') throw new Error('A mailbox message has no started turn; it cannot start an assignment.');
  const id = threadId(receipt.threadId);
  if (typeof receipt.turnId !== 'string' || !receipt.turnId.trim()) throw new Error('The receipt has no started turn id.');
  if (typeof role !== 'string' || !role.trim()) throw new Error('Specify the role for this assignment.');
  if (typeof stage !== 'string' || !stage.trim()) throw new Error('Specify the stage for this assignment.');
  if (parent === undefined) throw new Error('Specify the parent coordinator thread.');
  const allowedRoles = planRoleIds(feature);
  if (allowedRoles.size && !allowedRoles.has(role.trim())) throw new Error('The role is not part of this run.');
  const allowedStages = planStageIds(feature);
  if (allowedStages.size && !allowedStages.has(stage.trim())) throw new Error('The stage is not part of this run.');
  validateStageRole(feature, stage, role);

  if (receipt.parentThreadId) {
    // A new thread from `delegate start`: the parent must be the calling coordinator, and
    // the launch receipt must carry the harness. The workspace comes from the receipt; when
    // the receipt omits it, fall back to the run's workspace (the child was launched under
    // the run's project), which is then re-verified against the Host row at compaction.
    if (threadId(receipt.parentThreadId) !== parent) throw new Error('The receipt parent is not the calling coordinator.');
    if (typeof receipt.harnessId !== 'string' || !receipt.harnessId.trim()) throw new Error('The launch receipt has no harness id.');
    const cwd = typeof receipt.cwd === 'string' && receipt.cwd.trim() ? receipt.cwd.trim() : feature.workspace;
    if (!cwd) throw new Error('The launch receipt has no workspace and the run has no workspace.');
    await writeJson(executorFile(feature, id), {
      runId: feature.runId,
      threadId: id,
      harness: receipt.harnessId.trim(),
      cwd,
      role: role.trim(),
      stage: stage.trim(),
      parent,
      assignmentTurnId: receipt.turnId,
      receipt,
      at: new Date().toISOString(),
    });
    return;
  }

  // A follow-up `thread send` on an already-registered thread: verify the existing record
  // and update the active assignment to the newly started turn. The role must be unchanged;
  // the stage may move to another stage that is also assigned to that role.
  const existing = await readExecutor(feature, id);
  if (!existing) throw new Error('The thread was not registered by this run.');
  if (existing.parent !== parent) throw new Error('The thread is not registered under the calling coordinator.');
  // The follow-up receipt may omit the harness; when present it must match the record.
  if (typeof receipt.harnessId === 'string' && receipt.harnessId.toLowerCase() !== existing.harness.toLowerCase()) {
    throw new Error('The follow-up harness does not match the registered executor.');
  }
  if (existing.role && existing.role !== role.trim()) throw new Error('The role does not match the registered executor.');
  await writeJson(executorFile(feature, id), {
    ...existing,
    assignmentTurnId: receipt.turnId,
    stage: stage.trim(),
    receipt,
    at: new Date().toISOString(),
  });
}

function sharedRolesNotice(plan, currentRoleId) {
  const others = enabledSharedRoles(plan).filter(({ id }) => id !== currentRoleId);
  if (!others.length) return '';
  const items = others.map(({ label, prompt, sharedRules }) => {
    if (typeof sharedRules === 'string' && sharedRules.trim()) {
      return '- ' + label + ':\n' + sharedRules.trim();
    }
    const summary = typeof prompt === 'string'
      ? prompt.trim().replace(/\s+/g, ' ').slice(0, 220) : '';
    return '- ' + label + (summary ? ': ' + summary : '')
      + ' Coordinate access or requests for this shared resource through your coordinator.';
  });
  return [
    'Shared resources in this Crew run:',
    ...items,
    'Follow the rules above when working with these shared resources. When an operation, slot, or assistance from a resource owner is needed, ask your coordinator (coordinators contact the resource owner via call-shared).',
  ].join('\n');
}

// Send a follow-up to the role thread. The installed Host CLI takes the thread positionally
// (`thread send <thread>`), not as a `--thread` option. Returns the started receipt.
async function sendToRoleThread(dataDir, resolvedWorkspace, threadId, task, parent) {
  return await hostCommand(dataDir, resolvedWorkspace, [
    'thread', 'send', threadId, '--message', crewMessage(parent, task), '--watch', 'true', '--format', 'json',
  ]);
}

async function sendAssignment(feature, { threadId, role, stage, task, parent, dataDir, resolvedWorkspace, prepareAssignment }) {
  const notice = sharedRolesNotice(feature.crew, role);
  const body = notice ? [notice, task].join('\n\n') : task;
  async function send(compaction) {
    if (compaction?.status === 'busy' || compaction?.status === 'uncertain') {
      return { threadId, resumed: true, turnId: null, status: compaction.status, compaction };
    }
    const receipt = await sendToRoleThread(dataDir, resolvedWorkspace, threadId, body, parent);
    await registerExecutor(feature, { receipt, role, stage, parent });
    return { threadId, resumed: true, turnId: receipt.turnId, status: receipt.status, watch: receipt.watch,
      ...(compaction ? { compaction } : {}) };
  }
  return prepareAssignment ? prepareAssignment(threadId, send) : send();
}
// True when the call is an exact retry of the confirmed first launch for the same thread:
// the reservation is confirmed and its original stage and task match the call.
function isConfirmedReplay(threadId, reservation, stage, task) {
  return Boolean(reservation) &&
    reservation.threadId === threadId &&
    stage.trim() === reservation.stage &&
    task === reservation.task;
}

// The saved result of the confirmed first launch, returned for an exact retry so the work
// is never sent twice.
function confirmedLaunchResult(reservation) {
  return { threadId: reservation.threadId, resumed: false, turnId: reservation.turnId, status: reservation.receipt.status, watch: reservation.receipt.watch };
}

// Per-role first-launch reservation. It is persisted before the Host `delegate start` so
// competing callers for the same role serialize on one durable reservation instead of
// creating a second child. A confirmed reservation keeps the started receipt so a crash
// between the Host response and registration can be recovered by reusing the thread.
function launchReservationFile(feature, role) {
  return path.join(executorDir(feature), 'launch', role + '.json');
}

async function readLaunchReservation(feature, role) {
  return await readJson(launchReservationFile(feature, role));
}

// Exclusive create-then-link claim of the reservation, reusing the atomic publication
// pattern from crew-compact.mjs. Returns { record, created }: the on-disk record and whether
// this call created the file or another caller already had it.
async function claimLaunchReservation(feature, role, record) {
  const file = launchReservationFile(feature, role);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeJson(temp, record);
    try {
      await link(temp, file);
      return { record, created: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return { record: await readJson(file), created: false };
  } finally {
    await rm(temp, { force: true });
  }
}

// Crew-owned dispatch: resolve the run's stage-to-role pair and the role's selected
// harness, start or follow up the role thread through the Host CLI, and record the
// actually-returned turn as this run's assignment. The coordinator supplies the stage and
// the task; the receipt (and its turn id) is captured here, so a free-form receipt cannot
// authorize an assignment or relabel a follow-up. A per-role launch reservation is persisted
// before `delegate start` so a competing first launch reuses the confirmed thread or stops,
// and never creates a second child.
export async function launchExecutor(feature, { stage, task, parent, dataDir, workspace, prepareAssignment }) {
  if (typeof stage !== 'string' || !stage.trim()) throw new Error('Specify the stage for this assignment.');
  if (typeof task !== 'string' || !task.trim()) throw new Error('Specify the task for this assignment.');
  if (parent === undefined) throw new Error('Specify the parent coordinator thread.');
  // The executor workspace is the run workspace by default; a validated separate checkout
  // may be supplied for the first launch. The workspace is resolved once and kept for the
  // record, so rework preserves the assigned checkout.
  if (!workspace || typeof workspace !== 'string') throw new Error('The run has no workspace.');
  let resolvedWorkspace;
  try {
    resolvedWorkspace = await realpath(workspace);
  } catch {
    throw new Error('The workspace must be a directory.');
  }
  if (!(await stat(resolvedWorkspace)).isDirectory()) throw new Error('The workspace must be a directory.');

  // Resolve the role from the saved stage-to-role mapping.
  const entry = (feature?.crew?.stages ?? []).find((s) => s.id === stage.trim());
  if (!entry || typeof entry.role !== 'string' || !entry.role.trim()) throw new Error('The stage is not part of this run.');
  const role = entry.role.trim();

  // Resolve the selected harness for the role.
  const team = feature?.crew?.team ?? {};
  const choice = team[role];
  if (!choice || typeof choice.harness !== 'string' || !choice.harness.trim()) {
    throw new Error('No harness is selected for this role.');
  }

  // A role has one thread per run: an existing record means a follow-up, not a new launch.
  const existing = await findExecutorByRole(feature, role);
  // The confirmed reservation (if any) is needed for the replay check below and for the
  // recovery path, so it is read before dispatching.
  const reservation = await readLaunchReservation(feature, role);
  if (existing) {
    // An exact retry of the confirmed first launch is replayed even when the registry entry
    // already exists (including right after restoration), so the work is never sent twice.
    if (isConfirmedReplay(existing.threadId, reservation, stage, task)) {
      return confirmedLaunchResult(reservation);
    }
    return await sendAssignment(feature, { threadId: existing.threadId, role, stage, task,
      parent, dataDir, resolvedWorkspace, prepareAssignment });
  }

  // No record yet: resolve a first launch. A pending reservation from another caller stops
  // this call; a confirmed reservation reuses the started thread.
  if (reservation) {
    if (reservation.threadId) return await followExistingRole(feature, { stage, task, parent, dataDir, resolvedWorkspace, reservation, prepareAssignment });
    throw new Error('The role already has a pending launch; wait for the first dispatch to resolve before launching again.');
  }

  // Persist the launch reservation before invoking the Host so a competing caller sees the
  // in-flight launch. The stable request id makes a compatible retry correlateable at the
  // Host. A failed launch keeps the reservation pending so the outcome is never assumed
  // lost (fail closed); the coordinator removes it for an explicit retry.
  const scopeTag = feature.subfeaturePath ? '-part-' + String(feature.subfeaturePath).replaceAll('.', '-')
    : feature.subfeatureIndex ? '-part-' + feature.subfeatureIndex : '';
  const record = {
    runId: feature.runId,
    role,
    stage: stage.trim(),
    task,
    parent,
    workspace: resolvedWorkspace,
    requestId: 'crew-' + feature.runId + scopeTag + '-' + role,
    claimId: randomUUID(),
    at: new Date().toISOString(),
    threadId: null,
    turnId: null,
    receipt: null,
  };
  // Keep the submitted task as the replay key. Add saved prompts and shared-role notice to the first send.
  const rolePrompt = feature.crew.roles?.find(({ id }) => id === role)?.prompt;
  const notice = sharedRolesNotice(feature.crew, role);
  const firstTask = [rolePrompt, entry.prompt, notice, task]
    .filter((part) => typeof part === 'string' && part.trim())
    .join('\n\n');
  const taskText = crewMessage(parent, firstTask) + '\r\n'; // Host removes one trailing line ending from task files.
  if (Buffer.byteLength(taskText) > 256 * 1024) {
    throw new Error('The initial task and saved prompts exceed the Host task-file limit of 256 KiB.');
  }

  const directory = await mkdtemp(path.join(os.tmpdir(), 'crew-executor-'));
  const taskFile = path.join(directory, 'task.md');
  try {
    await writeFile(taskFile, taskText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    const claimed = await claimLaunchReservation(feature, role, record);
    if (!claimed.created) {
      // A competing caller claimed the reservation between the read and the claim.
      if (claimed.record.threadId) return await followExistingRole(feature, { stage, task, parent, dataDir, resolvedWorkspace, reservation: claimed.record, prepareAssignment });
      throw new Error('The role already has a pending launch; wait for the first dispatch to resolve before launching again.');
    }

    const roleTaskName = (crewRoleTaskNames(feature.crew) ?? {})[role];
    const receipt = await hostCommand(dataDir, resolvedWorkspace, [
      'delegate', 'start', '--harness', choice.harness.trim(), '--parent-thread', parent, '--cwd', resolvedWorkspace,
      '--task-name', roleTaskName ?? '', '--task-file', taskFile,
      ...(typeof choice.model === 'string' && choice.model.trim() ? ['--model', choice.model.trim()] : []),
      ...(typeof choice.thinking === 'string' && choice.thinking.trim() ? ['--thinking', choice.thinking.trim()] : []),
      '--request-id', record.requestId,
      '--watch', 'true', '--format', 'json',
    ]);
    // Persist the confirmed launch before registering the executor, so a crash in between
    // can be recovered from the reservation instead of launching a second child.
    await writeJson(launchReservationFile(feature, role), { ...record, threadId: receipt.threadId, turnId: receipt.turnId, receipt });
    await registerExecutor(feature, { receipt, role, stage, parent });
    return { threadId: receipt.threadId, resumed: false, turnId: receipt.turnId, status: receipt.status, watch: receipt.watch };
  } finally {
    await rm(taskFile, { force: true }).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}

// Resolve the role thread confirmed by an existing reservation. The record is restored from
// the reservation's original assignment fields (role, stage, parent, and receipt) so the
// saved turn and watch are never attributed to the current call. An exact retry of the
// confirmed launch (the same stage and task) returns the saved started result without
// another send. A different assignment sends to the recovered child and updates the stage
// and turn together only after the Host returns a valid started receipt; a rejected or
// ambiguous send leaves the original stage and turn intact.
async function followExistingRole(feature, { stage, task, parent, dataDir, resolvedWorkspace, reservation, prepareAssignment }) {
  if (reservation.parent !== parent) throw new Error('The reservation parent is not the calling coordinator.');
  if (!await readExecutor(feature, reservation.threadId)) {
    await registerExecutor(feature, { receipt: reservation.receipt, role: reservation.role, stage: reservation.stage, parent: reservation.parent });
  }
  // The same stage and task as the confirmed launch: the work already started, so return
  // the saved result instead of sending it again.
  if (isConfirmedReplay(reservation.threadId, reservation, stage, task)) {
    return confirmedLaunchResult(reservation);
  }
  return await sendAssignment(feature, { threadId: reservation.threadId, role: reservation.role, stage, task,
    parent, dataDir, resolvedWorkspace, prepareAssignment });
}

// Returns null when the thread has no record. A corrupt record throws, so a
// damaged registry fails closed instead of admitting an unknown thread.
export async function readExecutor(feature, rawThreadId) {
  return await readJson(executorFile(feature, threadId(rawThreadId)));
}

const sharedRoleGuidance = [
  'You are a shared resource owner for this Crew run.',
  'Coordinators (main and subfeature) send you requests via call-shared.',
  'Requests arriving while you are busy wait in your mailbox and are delivered in order.',
  'Follow your role prompt, keep shared resource state clean, avoid artificial wall-clock timers, and report each outcome clearly in this thread so the requesting coordinator can read it.',
].join(' ');

async function listSharedExecutors(feature) {
  const directory = sharedExecutorDir(feature);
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

async function claimSharedReservation(feature, role, record) {
  const file = path.join(sharedExecutorDir(feature), 'launch', role + '.json');
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeJson(temp, record);
    try {
      await link(temp, file);
      return { record, created: true };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return { record: await readJson(file), created: false };
  } finally {
    await rm(temp, { force: true });
  }
}

async function sendToSharedThread(dataDir, resolvedWorkspace, id, task, caller) {
  const messageText = crewMessage(caller, task);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'crew-shared-'));
  const messageFile = path.join(directory, 'message.md');
  try {
    await writeFile(messageFile, messageText + '\r\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return await hostCommand(dataDir, resolvedWorkspace, [
      'thread', 'send', id, '--message-file', messageFile, '--mailbox', 'true', '--watch', 'true', '--format', 'json',
    ]);
  } finally {
    await rm(messageFile, { force: true }).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}

// Dispatch a request from any authorized coordinator (main or subfeature) to a single
// run-wide shared/on-demand role thread. Subsequent calls use the Host mailbox so
// concurrent requests serialize cleanly without waking the main coordinator.
export async function callSharedRole(feature, { role, task, caller, rootThread, dataDir, workspace }) {
  if (typeof role !== 'string' || !role.trim()) throw new Error('Specify the shared role with --role.');
  if (typeof task !== 'string' || !task.trim()) throw new Error('Specify the request with --task.');
  const roleId = role.trim();
  const callerId = threadId(caller);
  const rootId = threadId(rootThread);
  const roleDef = (feature?.crew?.roles ?? []).find(({ id }) => id === roleId);
  const enabled = new Set(feature?.crew?.enabledRoles ?? []);
  if (!roleDef || roleDef.shared !== true || !enabled.has(roleId)) {
    throw new Error('The role is not an enabled shared role for this run.');
  }
  const choice = feature?.crew?.team?.[roleId];
  if (!choice || typeof choice.harness !== 'string' || !choice.harness.trim()) {
    throw new Error('No harness is selected for this shared role.');
  }
  if (!workspace || typeof workspace !== 'string') throw new Error('The run has no workspace.');
  let resolvedWorkspace;
  try {
    resolvedWorkspace = await realpath(workspace);
  } catch {
    throw new Error('The workspace must be a directory.');
  }
  if (!(await stat(resolvedWorkspace)).isDirectory()) throw new Error('The workspace must be a directory.');

  const existingRecords = (await listSharedExecutors(feature)).filter((entry) => entry?.role === roleId);
  if (existingRecords.length > 1) throw new Error('The shared role has more than one executor thread; this run is inconsistent.');
  const existing = existingRecords[0] ?? null;
  const reservationFile = path.join(sharedExecutorDir(feature), 'launch', roleId + '.json');
  const reservation = await readJson(reservationFile);

  if (existing) {
    if (reservation && reservation.threadId === existing.threadId && reservation.caller === callerId && reservation.task === task) {
      return {
        threadId: reservation.threadId, role: roleId, shared: true, resumed: false,
        delivery: 'started', turnId: reservation.turnId, status: reservation.receipt?.status, watch: reservation.watch,
      };
    }
    const receipt = await sendToSharedThread(dataDir, resolvedWorkspace, existing.threadId, task, callerId);
    return {
      threadId: existing.threadId, role: roleId, shared: true, resumed: true,
      delivery: receipt.delivery ?? 'started', turnId: receipt.turnId ?? null, status: receipt.status, watch: receipt.watch,
    };
  }

  if (reservation) {
    if (!reservation.threadId) {
      throw new Error('The shared role already has a pending launch; wait briefly and retry.');
    }
    await writeJson(path.join(sharedExecutorDir(feature), reservation.threadId + '.json'), {
      runId: feature.runId, threadId: reservation.threadId, harness: choice.harness.trim(),
      cwd: reservation.workspace, role: roleId, shared: true, parent: rootId,
      receipt: reservation.receipt, at: new Date().toISOString(),
    });
    if (reservation.caller === callerId && reservation.task === task) {
      return {
        threadId: reservation.threadId, role: roleId, shared: true, resumed: false,
        delivery: 'started', turnId: reservation.turnId, status: reservation.receipt?.status, watch: reservation.watch,
      };
    }
    const receipt = await sendToSharedThread(dataDir, resolvedWorkspace, reservation.threadId, task, callerId);
    return {
      threadId: reservation.threadId, role: roleId, shared: true, resumed: true,
      delivery: receipt.delivery ?? 'started', turnId: receipt.turnId ?? null, status: receipt.status, watch: receipt.watch,
    };
  }

  const record = {
    runId: feature.runId,
    role: roleId,
    shared: true,
    caller: callerId,
    task,
    parent: rootId,
    workspace: resolvedWorkspace,
    requestId: 'crew-' + feature.runId + '-shared-' + roleId,
    claimId: randomUUID(),
    at: new Date().toISOString(),
    threadId: null,
    turnId: null,
    receipt: null,
    watch: null,
  };
  const firstTask = [roleDef.prompt, sharedRoleGuidance, task]
    .filter((part) => typeof part === 'string' && part.trim())
    .join('\n\n');
  const taskText = crewMessage(callerId, firstTask) + '\r\n';
  if (Buffer.byteLength(taskText) > 256 * 1024) {
    throw new Error('The initial task and saved role prompt exceed the Host task-file limit of 256 KiB.');
  }

  const directory = await mkdtemp(path.join(os.tmpdir(), 'crew-shared-launch-'));
  const taskFile = path.join(directory, 'task.md');
  try {
    await writeFile(taskFile, taskText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    const claimed = await claimSharedReservation(feature, roleId, record);
    if (!claimed.created) {
      if (claimed.record?.threadId) {
        const receipt = await sendToSharedThread(dataDir, resolvedWorkspace, claimed.record.threadId, task, callerId);
        return {
          threadId: claimed.record.threadId, role: roleId, shared: true, resumed: true,
          delivery: receipt.delivery ?? 'started', turnId: receipt.turnId ?? null, status: receipt.status, watch: receipt.watch,
        };
      }
      throw new Error('The shared role already has a pending launch; wait briefly and retry.');
    }
    const roleTaskName = (crewRoleTaskNames(feature.crew) ?? {})[roleId] ?? roleDef.label;
    const isRootCaller = callerId === rootId;
    const receipt = await hostCommand(dataDir, resolvedWorkspace, [
      'delegate', 'start', '--harness', choice.harness.trim(), '--parent-thread', rootId, '--cwd', resolvedWorkspace,
      '--task-name', roleTaskName, '--task-file', taskFile,
      ...(typeof choice.model === 'string' && choice.model.trim() ? ['--model', choice.model.trim()] : []),
      ...(typeof choice.thinking === 'string' && choice.thinking.trim() ? ['--thinking', choice.thinking.trim()] : []),
      '--request-id', record.requestId,
      '--watch', isRootCaller ? 'true' : 'false', '--format', 'json',
    ]);
    const launchedId = threadId(receipt.threadId);
    // Persist the confirmed thread before registering any secondary watch so a watch
    // failure can never leave the reservation unconfirmed and trigger a second child.
    await writeJson(reservationFile, { ...record, threadId: launchedId, turnId: receipt.turnId, receipt, watch: receipt.watch });
    await writeJson(path.join(sharedExecutorDir(feature), launchedId + '.json'), {
      runId: feature.runId, threadId: launchedId, harness: choice.harness.trim(),
      cwd: resolvedWorkspace, role: roleId, shared: true, parent: rootId,
      receipt, at: new Date().toISOString(),
    });
    // When a subfeature coordinator initiates the first launch under the root run,
    // register the watch directly on the caller so the root coordinator is not woken up.
    let watch = receipt.watch;
    if (!isRootCaller) {
      try {
        watch = await hostCommand(dataDir, resolvedWorkspace, [
          'thread', 'watch', launchedId, '--notify', callerId, '--format', 'json',
        ]);
        await writeJson(reservationFile, { ...record, threadId: launchedId, turnId: receipt.turnId, receipt, watch });
      } catch (error) {
        watch = { state: 'notRegistered', reason: String(error?.message || 'watch registration failed') };
      }
    }
    return {
      threadId: launchedId, role: roleId, shared: true, resumed: false,
      delivery: 'started', turnId: receipt.turnId, status: receipt.status, watch,
    };
  } finally {
    await rm(taskFile, { force: true }).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}
