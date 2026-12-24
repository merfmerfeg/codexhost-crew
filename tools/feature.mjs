import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { hostCommand } from '../crew-cli.mjs';
import { approveWaves, enabledSharedRoles, parentSubfeaturePath, partContext, partDirectory, preparePart, registerPart, reportPart, rootProgress, splitPart, subfeatureState } from '../crew-subfeatures.mjs';
import { compactExecutor } from '../crew-compact.mjs';
import { callSharedRole, launchExecutor } from '../crew-executors.mjs';
import { crewMessage } from '../crew-messages.mjs';
import { crewRoleTaskNames, crewSnapshot, crewSubfeatures } from '../crew-model.mjs';
import { refineCrewTitle, startsCrewDevelopment } from '../crew-titles.mjs';
import { checkedChoices, crewLaunchDirectory, extensionId, featureFiles, progressSnapshot, readJson, selectedChoices, threadId, writeJson } from '../state.mjs';

const mainCoordinatorReminder = 'You are the Crew coordinator. Delegate coding, reviews, tests, docs, and stand operations via launch-executor or call-shared; do not do role work yourself, and record transitions with progress.';
const subCoordinatorReminder = 'You are a subfeature coordinator. Delegate work via launch-executor or call-shared, record transitions with part-progress, stay silent on normal running steps, escalate only on waiting/done/stopped, and write done summary as 1-2 short plain-language sentences (no hashes, CI IDs, or report paths).';

function sharedRolesSummary(plan) {
  const shared = enabledSharedRoles(plan);
  if (!shared.length) return '';
  return ' Enabled shared resources (call directly via call-shared): '
    + shared.map(({ id, label }) => label + ' (' + id + ')').join(', ') + '.';
}

function sharedRolesBrief(plan) {
  const shared = enabledSharedRoles(plan);
  if (!shared.length) return [];
  const lines = [
    'Enabled shared resources (call directly via call-shared instead of escalating to the main coordinator):',
  ];
  for (const { id, label, sharedRules } of shared) {
    lines.push('- ' + label + ' (' + id + ')' + (sharedRules?.trim() ? ': ' + sharedRules.trim() : ''));
  }
  return lines;
}

function claimedCrew(feature) {
  return {
    prepared: true,
    started: Boolean(feature.journal),
    ...feature,
    roleTaskNames: crewRoleTaskNames(feature.crew),
    sharedRoles: enabledSharedRoles(feature.crew),
    coordinatorReminder: mainCoordinatorReminder + sharedRolesSummary(feature.crew),
  };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    thread: { type: 'string' }, subfeature: { type: 'string' }, assignment: { type: 'string' }, name: { type: 'string' }, title: { type: 'string' },
    boundary: { type: 'string' }, workspace: { type: 'string' }, journal: { type: 'string' }, 'roles-json': { type: 'string' },
    stage: { type: 'string' }, role: { type: 'string' }, task: { type: 'string' }, watch: { type: 'boolean' },
    'data-json': { type: 'string' }, 'data-file': { type: 'string' }, 'data-dir': { type: 'string' }, launch: { type: 'string' },
  } });
  const [command] = positionals;
  const commands = [
    'prepare', 'claim', 'read', 'bind', 'split', 'progress', 'schedule', 'dispatch',
    'part-read', 'part-progress', 'part-split', 'compact', 'launch-executor', 'call-shared', 'send-message',
  ];
  if (positionals.length !== 1 || !commands.includes(command)) {
    throw new Error('Choose a Crew command: ' + commands.join(', ') + '.');
  }
  const hostDir = process.env.CODEXHOST_DATA_DIR || path.join(os.homedir(), '.codexhost');
  const dataDir = values['data-dir'] ?? path.join(hostDir, 'host-extension-data', extensionId);
  const caller = process.env.CODEXHOST_THREAD_ID || process.env.CODEX_THREAD_ID;
  if (command === 'send-message') {
    const from = threadId(caller);
    const to = threadId(values.thread);
    if (from === to) throw new Error('Choose another thread for this message.');
    if (!values.task?.trim()) throw new Error('Provide the message with --task.');
    return hostCommand(dataDir, process.cwd(), ['thread', 'send', to, '--message', crewMessage(from, values.task),
      '--mailbox', 'true', ...(values.watch ? ['--watch', 'true'] : []), '--format', 'compact']);
  }
  const thread = values.thread ?? caller;
  const files = featureFiles(dataDir, thread);
  const before = await readJson(files.feature);
  const roleOverrides = values['roles-json'] ? checkedChoices(JSON.parse(values['roles-json'])) : null;

  if (command === 'compact') {
    // The feature file belongs to the coordinator that runs the helper; the
    // executor is the target, not the owner of the run.
    if (!values.thread) throw new Error('Specify the executor thread to compact.');
    const bound = await readJson(featureFiles(dataDir, caller).feature);
    if (!bound?.journal) throw new Error('Bind the run before compacting an executor.');
    return compactExecutor(bound, values.thread, values.boundary, dataDir, caller);
  }

  if (command === 'call-shared') {
    if (!values.role) throw new Error('Specify the shared role with --role.');
    if (!values.task) throw new Error('Specify the request with --task.');
    const callerId = threadId(caller);
    const rootId = threadId(thread);
    const bound = await readJson(featureFiles(dataDir, rootId).feature);
    if (!bound?.journal) throw new Error('Bind the run before calling a shared role.');
    let workspace = values.workspace ?? bound.workspace;
    if (callerId !== rootId) {
      if (values.subfeature === undefined) {
        throw new Error('Specify --thread <main-coordinator> and --subfeature <path> when calling a shared role from a subfeature coordinator.');
      }
      const part = await partContext(bound, values.subfeature, callerId);
      workspace = values.workspace ?? part.workspace ?? bound.workspace;
    }
    return callSharedRole(bound, {
      role: values.role, task: values.task, caller: callerId, rootThread: rootId, dataDir, workspace,
    });
  }

  if (command === 'launch-executor') {
    // Crew-owned dispatch: start or follow up the role thread for the selected stage through
    // the Host CLI, capture the full receipt (with the started turn), and record it. The
    // stage-to-role pair and the selected harness come from the saved run plan; the
    // coordinator supplies only the stage and the task. A free-form receipt cannot authorize
    // an assignment because the receipt is captured here, not provided by the caller.
    if (!values.stage) throw new Error('Specify the stage for this assignment.');
    if (!values.task) throw new Error('Specify the task for this assignment.');
    const parent = threadId(caller);
    let bound = values.subfeature === undefined ? await readJson(featureFiles(dataDir, parent).feature) : before;
    if (!bound?.journal) throw new Error('Bind the run before launching an executor.');
    if (values.subfeature !== undefined) {
      if (!values.thread) throw new Error('Specify the main coordinator with --thread for a subfeature assignment.');
      const part = await partContext(bound, values.subfeature, parent);
      bound = { ...bound, subfeaturePath: part.path, workspace: part.workspace,
        crew: { ...bound.crew, stages: part.stages.map((stage) => ({ ...stage, id: stage.key })) } };
    } else if (values.stage === '_schedule' && bound.crew?.parallel) {
      bound = { ...bound, crew: { ...bound.crew, stages: [
        ...bound.crew.stages, { id: '_schedule', role: 'architect' },
      ] } };
    }
    return launchExecutor(bound, {
      stage: values.stage, task: values.task, parent, dataDir, workspace: values.workspace ?? bound.workspace,
      prepareAssignment: (id, send) => compactExecutor(bound, id, undefined, dataDir, parent, undefined, { afterCompaction: send }),
    });
  }

  if (command === 'claim') {
    const directory = crewLaunchDirectory(dataDir, values.launch);
    const record = await readJson(path.join(directory, 'launch.json'));
    if (!record?.plan) throw new Error('Crew launch not found.');
    const coordinator = record.coordinatorThread ?? record.thread;
    if (coordinator && featureFiles(dataDir, coordinator).feature !== files.feature) {
      throw new Error('This Crew run belongs to another thread.');
    }
    const workspace = await realpath(values.workspace ?? process.cwd());
    if (workspace !== record.workspace) throw new Error('Open the Crew thread in its original project directory.');
    if (before && before.runId !== values.launch) throw new Error('This thread already has a different Crew run.');
    const feature = before ?? {
      runId: values.launch, name: record.plan.slug, title: record.plan.name, workspace,
      crew: record.plan, createdAt: new Date().toISOString(), attachments: record.attachments,
      ...(record.coordinatorThread ? { existingCoordinator: true } : {}),
    };
    if (!before) await writeJson(files.feature, feature);
    return claimedCrew(feature);
  }

  if (command === 'prepare') {
    if (before?.crew) throw new Error('This thread already has a Crew plan.');
    const name = values.name ?? '';
    if (!/^[a-z\d][a-z\d-]{0,99}$/.test(name)) throw new Error('Use a short name with lowercase letters, digits, and hyphens.');
    if (before?.name === name) return { prepared: true, started: Boolean(before.journal), name };
    const workspace = await realpath(values.workspace ?? process.cwd());
    if (!(await stat(workspace)).isDirectory()) throw new Error('The workspace must be a directory.');
    const title = values.title?.trim() || name;
    await writeJson(files.feature, { runId: randomUUID(), name, title: title.slice(0, 160), workspace, suggestions: roleOverrides });
    return { prepared: true, started: false, name };
  }

  if (!before && command === 'read') return { prepared: false, choices: null };
  if (!before) throw new Error('Claim the Crew run before recording progress.');
  if (command === 'read' && before.crew) return { ...claimedCrew(before),
    ...(before.journal && before.crew.subfeatureCoordinators ? await subfeatureState(before) : {}) };
  if (command === 'part-read') {
    const ctx = await partContext(before, values.subfeature, caller, values.assignment);
    return { ...ctx, coordinatorReminder: subCoordinatorReminder + sharedRolesSummary(before.crew) };
  }
  if (['progress', 'split', 'schedule', 'dispatch', 'part-progress', 'part-split'].includes(command)) {
    if (!before.journal) throw new Error('Bind status.md before recording progress.');
    if (Boolean(values['data-json']) === Boolean(values['data-file'])) throw new Error('Specify either --data-json or --data-file.');
    let input = JSON.parse((values['data-json'] ?? await readFile(values['data-file'], 'utf8')).replace(/^\uFEFF/, ''));
    if (command === 'part-split') {
      return splitPart(before, values.subfeature, caller, input);
    }
    if (command === 'part-progress') {
      const { snapshot, notifyThread, path: partPath, name } = await reportPart(before, values.subfeature, caller, input);
      if (['done', 'stopped', 'waiting'].includes(snapshot.kind)) {
        // Subfeature coordinators are launched without a parent watch so routine yields
        // never wake the parent. Notify the direct parent explicitly only for escalations
        // or terminal handoffs.
        const recipient = notifyThread ?? threadId(thread);
        const notice = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
        const receipt = path.join(partDirectory(before, partPath), 'notice.json');
        if ((await readJson(receipt))?.notice !== notice) {
          const reasonTag = snapshot.escalation ? ' [' + snapshot.escalation + ']' : '';
          const message = 'Crew subfeature ' + partPath + ' (' + name + ') is ' + snapshot.kind + reasonTag
            + '. Read its saved progress and coordinator thread before continuing. '
            + (snapshot.waiting || snapshot.summary)
            + '\n\n[Coordinator reminder: keep coordinating through Crew helper commands; do not edit code or run builds/tests directly.]';
          await hostCommand(dataDir, before.workspace, ['thread', 'send', recipient, '--mailbox', 'true',
            '--message', crewMessage(threadId(caller), message), '--format', 'compact']);
          await writeJson(receipt, { notice });
        }
      }
      return snapshot;
    }
    if (command === 'schedule') {
      if (values.subfeature !== undefined) return approveWaves(before, input, values.subfeature, caller);
      if (before.crew?.subfeatureCoordinators && caller && threadId(thread) !== threadId(caller)) {
        throw new Error('Only the main coordinator can update the shared run.');
      }
      return approveWaves(before, input);
    }
    if (command === 'dispatch') {
      const isNested = parentSubfeaturePath(values.subfeature) !== null;
      if (!isNested && before.crew?.subfeatureCoordinators && caller && threadId(thread) !== threadId(caller)) {
        throw new Error('Only the main coordinator can update the shared run.');
      }
      const request = await preparePart(before, values.subfeature, input.workspace, input.brief, caller);
      const workspace = request.workspace;
      if (request.thread) return { thread: request.thread, resumed: true };
      const parentForHost = request.parentThread ?? threadId(thread);
      const guide = fileURLToPath(new URL('../skill/crew/subfeatures.md', import.meta.url));
      const sharedLines = sharedRolesBrief(before.crew);
      const message = [
        'You are the coordinator for subfeature ' + request.path + ' (' + request.name + '). Read ' + JSON.stringify(guide) + ', section "Subfeature coordinator".',
        'Your main run thread is ' + threadId(thread) + (request.parentThread ? ' and your direct parent coordinator is ' + request.parentThread : '') + '.',
        'Read your assignment immediately by running this command as an argument array:',
        JSON.stringify([process.execPath, fileURLToPath(import.meta.url), 'part-read', '--data-dir', dataDir, '--thread', threadId(thread), '--subfeature', request.path, '--assignment', request.requestId]),
        'Keep those helper arguments for part-progress, launch-executor, call-shared, and (if this subfeature is too large) part-split.',
        ...sharedLines,
        'Coordinator rules: never edit source code, tests, docs, or run builds/stands yourself—delegate to roles. Stay silent during normal running progress; wake your parent only through part-progress on waiting (with escalation reason), done, or stopped. Keep done summary to 1-2 short sentences in plain human language for the panel (put hashes, CI IDs, verdicts, and report paths in status.md and your thread reply).',
      ].join('\n');
      const name = ('Coordinator · ' + request.path + ' · ' + request.name).slice(0, 120);
      const coord = before.crew?.coordinator;
      const coordHarness = coord?.harness || 'codex';
      const result = await hostCommand(dataDir, workspace, [
        'delegate', 'start', '--harness', coordHarness, '--parent-thread', parentForHost, '--cwd', workspace,
        '--task-name', name, '--task', crewMessage(parentForHost, message),
        ...(coord?.model ? ['--model', coord.model] : []),
        ...(coord?.thinking ? ['--thinking', coord.thinking] : []),
        '--request-id', request.requestId, '--watch', 'false', '--format', 'compact',
      ]);
      await registerPart(before, request.path, result.thread, request.requestId);
      return result;
    }
    if (before.crew?.subfeatureCoordinators && caller && threadId(thread) !== threadId(caller)) throw new Error('Only the main coordinator can update the shared run.');
    const file = path.join(path.dirname(before.journal), 'status.json');
    const previous = await readJson(file);
    if (command === 'split') {
      if (!before.crew?.split || before.crew.subfeatures.length) throw new Error('Subfeatures are already set or splitting is disabled.');
      if (previous?.kind !== 'waiting' || previous.step !== 'split') throw new Error('Record that the run is waiting for subfeature approval before using split.');
      const subfeatures = crewSubfeatures(input);
      if (!subfeatures.length) throw new Error('Specify the approved subfeatures.');
      await writeJson(files.feature, { ...before, crew: { ...before.crew, subfeatures } });
      return { updated: true, subfeatures };
    }
    if (previous && previous.version !== (before.crew ? 2 : 1)) throw new Error('Unsupported status.json version.');
    if (before.crew?.subfeatureCoordinators) input = rootProgress(before, input, await subfeatureState(before));
    const snapshot = before.crew ? crewSnapshot(before.crew, input, previous) : progressSnapshot(input, previous);
    await writeJson(file, snapshot);
    if (before.crew && !before.existingCoordinator && startsCrewDevelopment(before.crew, snapshot, previous)) {
      const reserved = await writeFile(files.title, JSON.stringify({ runId: before.runId }), { flag: 'wx', mode: 0o600 })
        .then(() => true, () => false);
      if (reserved) {
        const title = await refineCrewTitle(dataDir, threadId(thread), before, input.confirmedScope);
        if (title) await writeJson(files.title, { runId: before.runId, title }).catch(() => {});
      }
    }
    return { updated: true, kind: snapshot.kind, current: before.crew ? snapshot.step : snapshot.current, completed: snapshot.completed };
  }
  const selection = selectedChoices(before, await readJson(files.selection));
  if (command === 'read') return { prepared: true, name: before.name, choices: before.journal ? before.accepted : selection };

  if (!values.journal || !path.isAbsolute(values.journal)) throw new Error('Specify the absolute path to status.md.');
  const journal = await realpath(values.journal);
  const relative = path.relative(before.workspace, journal);
  if (path.basename(journal).toLowerCase() !== 'status.md' || relative === '..' || relative.startsWith('..' + path.sep)
      || path.isAbsolute(relative) || !(await stat(journal)).isFile()) {
    throw new Error('Keep status.md inside the run workspace.');
  }
  if (before.journal && before.journal !== journal) throw new Error('This run already has a different journal.');
  const accepted = before.crew?.team ?? roleOverrides ?? before.accepted ?? selection;
  await writeJson(files.feature, { ...before, journal, accepted });
  return { bound: true, name: before.name, choices: accepted };
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
