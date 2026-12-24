import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { activate } from '../backend.mjs';
import { checkedCrewLibrary, crewConfiguration, currentCrewLibrary, defaultCrewLibrary } from '../crew-library.mjs';
import { checkedCrewPlan, crewSteps } from '../crew-model.mjs';
import { allSubfeatureCoordinatorThreads } from '../crew-subfeatures.mjs';
import { incomingMessages } from '../crew-messages.mjs';
import { renderCrewPanel } from '../crew-panel.mjs';
import { featureFiles, writeJson } from '../state.mjs';

const helper = fileURLToPath(new URL('../tools/feature.mjs', import.meta.url));
const execute = promisify(execFile);
const choice = { harness: 'codex', model: 'fixture', thinking: 'high' };
const draft = { description: 'Prepare three independent checks', enabledRoles: ['developer', 'architect'],
  assignments: { development: 'developer', cleanup: 'developer' }, team: { developer: choice, architect: choice },
  split: true, parallel: true, subfeatures: ['Client', 'Service', 'Integration'] };

test('parallel selection survives presets and requires an available architect', () => {
  const library = defaultCrewLibrary();
  const selected = crewConfiguration(draft, library);
  assert.deepEqual(selected.enabledRoles, ['developer', 'architect']);
  assert.deepEqual(selected.team.architect, choice);
  assert.equal(selected.parallel, true);
  assert.equal(crewConfiguration({ ...draft, split: false }, library).parallel, false);
  assert.throws(() => checkedCrewPlan({ ...draft, team: { developer: choice } }, library), /Architect/);
  const saved = structuredClone(library);
  saved.stages = saved.stages.filter(s => s.id !== 'architecture-review');
  saved.stages[0].prompt = 'Keep this custom research prompt';
  const updated = currentCrewLibrary(saved);
  assert.equal(updated.stages.filter(s => s.id === 'architecture-review').length, 1);
  assert.equal(updated.stages[0].prompt, saved.stages[0].prompt);
  assert.equal(currentCrewLibrary(updated), updated);
});

for (const parallel of [false, true]) {
  test('split runs delegate, report and resume ' + (parallel ? 'in architect-approved groups' : 'sequentially'), async t => {
    const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-coordinators-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const data = path.join(dir, 'data');
    const maxIterations = parallel ? null : 2;
    const plan = checkedCrewPlan({ ...draft, parallel, maxIterations }, defaultCrewLibrary());
    const journal = path.join(dir, 'status.md');
    await writeFile(journal, '# Synthetic run');
    await writeFile(path.join(dir, 'thread'), `
      const fs = require('node:fs');
      fs.appendFileSync('notifications.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n');
      console.log(JSON.stringify({ delivery: 'mailbox' }));
    `);
    const feature = { crew: plan, workspace: dir, journal, title: 'Synthetic run', runId: 'fixture-run' };
    await writeJson(featureFiles(data, 'root-fixture').feature, feature);
    const workspaces = {};
    for (const index of [1, 2, 3]) {
      const workspace = workspaces[index] = path.join(dir, 'work-' + index);
      await mkdir(workspace);
      // The Node executable stands in for the Host CLI and loads "delegate" in the selected workspace.
      await writeFile(path.join(workspace, 'delegate'), `
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        fs.appendFileSync('calls.jsonl', JSON.stringify(args) + '\\n');
        console.log(JSON.stringify({ thread: 'codex://threads/child-${index}', watch: { state: 'watching' } }));
      `);
    }
    const handlers = new Map();
    activate({ dataDir: data, handle: (name, handler) => handlers.set(name, handler) });
    const panel = () => handlers.get('panel')({ crew: true, thread: 'root-fixture' });
    async function cli(caller, command, index, input) {
      const args = [helper, command, '--thread', 'root-fixture', '--data-dir', data];
      if (index) args.push('--subfeature', String(index));
      if (input) args.push('--data-json', JSON.stringify(input));
      const { stdout } = await execute(process.execPath, args, { windowsHide: true, cwd: dir,
        env: { ...process.env, CODEXHOST_THREAD_ID: caller, CODEX_THREAD_ID: caller, CODEXHOST_CLI_PATH: process.execPath } });
      return JSON.parse(stdout);
    }
    const root = (command, index, input) => cli('root-fixture', command, index, input);
    const dispatch = index => root('dispatch', index, { workspace: workspaces[index], brief: 'Verify item ' + index });
    const report = (index, value) => cli('child-' + index, 'part-progress', index, value);
    const running = index => report(index, { kind: 'running', step: index + '/development', completed: [] });
    const finish = index => report(index, { kind: 'done', summary: 'Passed; see the development report.', completed: [index + '/development'] });
    await root('progress', null, { kind: 'running', step: 'subfeatures', completed: [] });
    if (parallel) {
      await assert.rejects(dispatch(1), /architect must approve/);
      const schedule = { waves: [[1, 2], [3]], reason: 'Separate checkouts; integration needs both revisions.',
        report: '02-decisions.md', architect: 'main-architect', workspaces };
      await assert.rejects(root('schedule', null, { ...schedule, waves: [[1, 1], [3]] }), /exactly once/);
      await assert.rejects(root('schedule', null, { ...schedule, workspaces: { 1: dir, 2: workspaces[2] } }), /non-overlapping/);
      await root('schedule', null, schedule);
      await Promise.all([dispatch(1), dispatch(2)]);
      await Promise.all([running(1), running(2)]);
      const view = await panel();
      const surface = {};
      renderCrewPanel(surface, view, {}, { mode: 'rail' });
      assert.match(surface.innerHTML, /2 running/);
      assert.equal((surface.innerHTML.match(/cc-group-open/g) ?? []).length, 2);
      await report(2, { kind: 'waiting', step: '2/development', escalation: 'user_decision', waiting: 'Confirm the service version', completed: [] });
      const waitingView = await panel();
      renderCrewPanel(surface, waitingView, {}, { mode: 'rail' });
      assert.match(surface.innerHTML, /1 running · 1 waiting/);
      assert.match(surface.innerHTML, /Confirm the service version/);
      renderCrewPanel(surface, waitingView, {}, { mode: 'sidebar' });
      assert.match(surface.innerHTML, /Confirm the service version/);
      assert.match(surface.innerHTML, /data-cc-action="menu"/);
      assert.doesNotMatch(surface.innerHTML, /cc-strip|data-cc-action="collapse"/);
    } else {
      await assert.rejects(dispatch(2), /Earlier subfeatures/);
      await dispatch(1);
      await running(1);
    }
    const sent = JSON.parse((await readFile(path.join(workspaces[1], 'calls.jsonl'), 'utf8')).trim());
    assert.equal(sent[sent.indexOf('--parent-thread') + 1], 'root-fixture');
    assert.equal(sent[sent.indexOf('--watch') + 1], 'false');
    assert.match(sent[sent.indexOf('--task') + 1], /part-read/);
    assert.match(sent[sent.indexOf('--task') + 1], /never edit source code/i);
    assert.equal(incomingMessages(sent[sent.indexOf('--task') + 1]).entries[0].thread, 'root-fixture');
    assert.deepEqual(await dispatch(1), { thread: 'child-1', resumed: true });
    assert.equal((await readFile(path.join(workspaces[1], 'calls.jsonl'), 'utf8')).trim().split('\n').length, 1);
    const selected = await cli('child-1', 'part-read', 1);
    assert.equal(selected.maxIterations, maxIterations);
    assert.match(selected.coordinatorReminder, /subfeature coordinator/i);
    const fourth = report(1, { kind: 'running', step: '1/development', round: 4, completed: [] });
    if (parallel) assert.equal((await fourth).round, 4);
    else await assert.rejects(fourth, /Iteration limit/);
    assert.equal(selected.stages[0].key, '1/development');
    assert.equal(selected.team.developer.model, 'fixture');
    await assert.rejects(cli('child-2', 'part-read', 1), /different coordinator/);
    await assert.rejects(report(1, { kind: 'running', step: '2/development', completed: [] }), /own|only this subfeature/);
    await assert.rejects(root('progress', null, { kind: 'running', step: 'cleanup', completed: [] }), /all subfeature coordinators/);
    await finish(1);
    await assert.rejects(dispatch(3), /Earlier subfeatures/);
    if (!parallel) await dispatch(2);
    await finish(2);
    await dispatch(3);
    await finish(3);
    await finish(3);
    const notices = (await readFile(path.join(dir, 'notifications.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(notices.length, parallel ? 4 : 3);
    assert.ok(notices.every(args => args[1] === 'root-fixture' && args[args.indexOf('--mailbox') + 1] === 'true'));
    assert.ok(notices.every(args => /^child-[123]$/.test(incomingMessages(args[args.indexOf('--message') + 1]).entries[0].thread)));
    assert.ok(notices.every(args => /Coordinator reminder/i.test(args[args.indexOf('--message') + 1])));
    if (parallel) assert.match(notices[0][notices[0].indexOf('--message') + 1], /\[user_decision\]/);
    const after = await root('progress', null, { kind: 'running', step: 'cleanup', completed: [] });
    assert.deepEqual(after.completed, ['1/development', '2/development', '3/development']);
    assert.deepEqual((await panel()).parts.map(part => part.progress.kind), ['done', 'done', 'done']);
    assert.deepEqual(crewSteps(plan).map(s => s.key), [...after.completed, 'cleanup']);
  });
}

test('nested subfeature coordinators split, escalate only to direct parent, enforce depth, and render as a tree', async (t) => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-nested-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  const plan = checkedCrewPlan({ ...draft, parallel: false, subfeatures: ['Heavy feature', 'Small feature'] }, defaultCrewLibrary());
  const journal = path.join(dir, 'status.md');
  await writeFile(journal, '# Nested run');
  await writeFile(path.join(dir, 'thread'), `
    const fs = require('node:fs');
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'notifications.jsonl'))}, JSON.stringify(process.argv.slice(2)) + '\\n');
    console.log(JSON.stringify({ delivery: 'mailbox' }));
  `);
  await writeFile(path.join(dir, 'delegate'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const name = args[args.indexOf('--task-name') + 1] || '';
    const match = name.match(/Coordinator · ([\\d.]+)/);
    const id = 'coord-' + (match ? match[1].replaceAll('.', '-') : 'unknown');
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'dispatches.jsonl'))}, JSON.stringify({ id, args }) + '\\n');
    console.log(JSON.stringify({ thread: 'codex://threads/' + id, watch: { state: 'notRegistered' } }));
  `);
  const feature = { crew: plan, workspace: dir, journal, title: 'Nested run', runId: 'nested-run' };
  await writeJson(featureFiles(data, 'root-nested').feature, feature);
  const handlers = new Map();
  activate({ dataDir: data, handle: (name, handler) => handlers.set(name, handler) });
  const panel = () => handlers.get('panel')({ crew: true, thread: 'root-nested' });
  async function cli(caller, command, subfeature, input) {
    const args = [helper, command, '--thread', 'root-nested', '--data-dir', data];
    if (subfeature !== null && subfeature !== undefined) args.push('--subfeature', String(subfeature));
    if (input !== undefined) args.push('--data-json', JSON.stringify(input));
    const { stdout } = await execute(process.execPath, args, { windowsHide: true, cwd: dir,
      env: { ...process.env, CODEXHOST_THREAD_ID: caller, CODEX_THREAD_ID: caller, CODEXHOST_CLI_PATH: process.execPath } });
    return JSON.parse(stdout);
  }

  await cli('root-nested', 'progress', null, { kind: 'running', step: 'subfeatures', completed: [] });
  await cli('root-nested', 'dispatch', '1', { brief: 'Coordinate heavy feature' });
  await assert.rejects(cli('other-thread', 'part-split', '1', ['Part A', 'Part B']), /Only this subfeature/);

  const splitResult = await cli('coord-1', 'part-split', '1', ['Part A', 'Part B']);
  assert.deepEqual(splitResult.children, [{ path: '1.1', name: 'Part A' }, { path: '1.2', name: 'Part B' }]);
  await assert.rejects(cli('coord-1', 'dispatch', '1.1', { brief: 'Sub A' }), /step "subfeatures"/);
  await cli('coord-1', 'part-progress', '1', { kind: 'running', step: 'subfeatures', completed: [] });
  await assert.rejects(cli('coord-1', 'dispatch', '1.2', { brief: 'Sub B' }), /Earlier subfeatures/);

  await cli('coord-1', 'dispatch', '1.1', { brief: 'Sub A' });
  const ctx11 = await cli('coord-1-1', 'part-read', '1.1');
  assert.equal(ctx11.path, '1.1');
  assert.equal(ctx11.parentPath, '1');
  assert.equal(ctx11.parentCoordinator, 'coord-1');
  assert.equal(ctx11.depth, 2);
  assert.equal(ctx11.stages[0].key, '1.1/development');

  // Verify nested coordinator is protected from compaction.
  const coordThreads = await allSubfeatureCoordinatorThreads(feature);
  assert.ok(coordThreads.has('coord-1'));
  assert.ok(coordThreads.has('coord-1-1'));

  // Routine running update must NOT notify anyone.
  await cli('coord-1-1', 'part-progress', '1.1', { kind: 'running', step: '1.1/development', completed: [] });
  await assert.rejects(readFile(path.join(dir, 'notifications.jsonl'), 'utf8'), { code: 'ENOENT' });

  // Panel renders nested children under parent subfeature.
  const surface = {};
  renderCrewPanel(surface, await panel(), {}, { mode: 'rail' });
  assert.match(surface.innerHTML, /cc-plan-children/);
  assert.match(surface.innerHTML, /Part A/);
  assert.match(surface.innerHTML, /1\.1/);

  // Escalation from 1.1 goes ONLY to coord-1, never to root-nested.
  await assert.rejects(
    cli('coord-1-1', 'part-progress', '1.1', { kind: 'waiting', step: '1.1/development', escalation: 'invalid_reason', waiting: 'Bad', completed: [] }),
    /escalation reason/,
  );
  await cli('coord-1-1', 'part-progress', '1.1', { kind: 'waiting', step: '1.1/development', escalation: 'architect', waiting: 'Need contract decision', completed: [] });
  let notices = (await readFile(path.join(dir, 'notifications.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.equal(notices.length, 1);
  assert.equal(notices[0][1], 'coord-1');
  assert.match(notices[0][notices[0].indexOf('--message') + 1], /\[architect\]/);

  // Depth 3 works (1.1 -> 1.1.1), depth 4 is rejected.
  await cli('coord-1-1', 'part-split', '1.1', ['Leaf']);
  await cli('coord-1-1', 'part-progress', '1.1', { kind: 'running', step: 'subfeatures', completed: [] });
  await cli('coord-1-1', 'dispatch', '1.1.1', { brief: 'Deep leaf' });
  await assert.rejects(cli('coord-1-1-1', 'part-split', '1.1.1', ['Too deep']), /limited to 3 levels/);
  await cli('coord-1-1-1', 'part-progress', '1.1.1', { kind: 'done', summary: 'Leaf done', completed: ['1.1.1/development'] });

  // Finish 1.1 -> notifies coord-1; coord-1 cannot finish until 1.2 finishes.
  await cli('coord-1-1', 'part-progress', '1.1', { kind: 'done', summary: 'Part A done', completed: [] });
  await assert.rejects(cli('coord-1', 'part-progress', '1', { kind: 'done', summary: 'Too early', completed: [] }), /nested subfeature coordinators/);

  await cli('coord-1', 'dispatch', '1.2', { brief: 'Sub B' });
  await cli('coord-1-2', 'part-progress', '1.2', { kind: 'done', summary: 'Part B done', completed: ['1.2/development'] });
  await cli('coord-1', 'part-progress', '1', { kind: 'done', summary: 'Heavy feature done', completed: [] });

  notices = (await readFile(path.join(dir, 'notifications.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const rootNotices = notices.filter((args) => args[1] === 'root-nested');
  assert.equal(rootNotices.length, 1);
  assert.equal(incomingMessages(rootNotices[0][rootNotices[0].indexOf('--message') + 1]).entries[0].thread, 'coord-1');
  assert.match(rootNotices[0][rootNotices[0].indexOf('--message') + 1], /Heavy feature done/);

  const dispatches = (await readFile(path.join(dir, 'dispatches.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.ok(dispatches.every(({ args }) => args[args.indexOf('--watch') + 1] === 'false'));
  assert.ok(dispatches.every(({ args }) => /plain human language/i.test(args[args.indexOf('--task') + 1])));
  assert.equal(dispatches.find(({ id }) => id === 'coord-1-1').args[dispatches.find(({ id }) => id === 'coord-1-1').args.indexOf('--parent-thread') + 1], 'coord-1');

  // Panel renders short summaries directly and clamps long verbose summaries with a toggle.
  const longView = await panel();
  longView.parts[0].progress.summary = 'Detailed summary '.repeat(25);
  const doneSurface = {};
  renderCrewPanel(doneSurface, longView, {}, { mode: 'rail' });
  assert.match(doneSurface.innerHTML, /cc-part-clamped/);
  assert.match(doneSurface.innerHTML, /data-cc-action="toggle-summary"/);
  assert.match(doneSurface.innerHTML, />Part A done</);
});

test('shared on-demand roles survive library/presets without stages and route subfeature calls to one run-wide thread', async (t) => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-shared-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  const sharedRole = {
    id: 'role-9f8e7d6c-5b4a-4321-89ab-cdef01234567',
    label: 'Stand Operator',
    icon: 'terminal',
    shared: true,
    sharedRules: 'Request a slot (s1..s3) through your coordinator, run checks directly inside that slot, and release it when finished.',
    prompt: 'Manage slots and maintain the shared test stand cleanly without artificial wall-clock timers.',
  };
  const library = defaultCrewLibrary();
  library.roles.push(sharedRole);
  const checkedLib = checkedCrewLibrary(library);
  assert.equal(checkedLib.roles.find(({ id }) => id === sharedRole.id).shared, true);
  assert.equal(checkedLib.roles.find(({ id }) => id === sharedRole.id).sharedRules, sharedRole.sharedRules);
  assert.equal('shared' in checkedLib.roles.find(({ id }) => id === 'developer'), false);
  const nonSharedCopy = structuredClone(checkedLib);
  delete nonSharedCopy.roles.find(({ id }) => id === sharedRole.id).shared;
  assert.equal('sharedRules' in checkedCrewLibrary(nonSharedCopy).roles.find(({ id }) => id === sharedRole.id), false);

  const sharedDraft = {
    description: 'Verify shared stand access',
    assignments: { development: 'developer', cleanup: 'developer' },
    enabledRoles: ['developer', sharedRole.id],
    team: { developer: choice, [sharedRole.id]: choice },
    split: true,
    parallel: false,
    subfeatures: ['Part 1', 'Part 2'],
  };
  const config = crewConfiguration(sharedDraft, checkedLib);
  assert.ok(config.enabledRoles.includes(sharedRole.id));
  assert.deepEqual(config.team[sharedRole.id], choice);
  assert.throws(() => checkedCrewPlan({ ...sharedDraft, team: { developer: choice } }, checkedLib), /Stand Operator/);

  const plan = checkedCrewPlan(sharedDraft, checkedLib);
  const journal = path.join(dir, 'status.md');
  await writeFile(journal, '# Shared role run');
  const feature = { crew: plan, workspace: dir, journal, title: 'Shared role run', runId: 'shared-run' };
  await writeJson(featureFiles(data, 'root-shared').feature, feature);

  await writeFile(path.join(dir, 'delegate'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const taskFile = args.includes('--task-file') ? args[args.indexOf('--task-file') + 1] : null;
    const taskContent = taskFile ? fs.readFileSync(taskFile, 'utf8') : (args.includes('--task') ? args[args.indexOf('--task') + 1] : '');
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'host-calls.jsonl'))}, JSON.stringify({ cmd: 'delegate', args, taskContent }) + '\\n');
    const name = args[args.indexOf('--task-name') + 1] || '';
    const id = name.startsWith('Coordinator') ? 'sub-' + name.match(/Coordinator · (\\d+)/)[1]
      : name.startsWith('Developer') ? 'dev-1' : 'shared-stand-thread';
    console.log(JSON.stringify({ thread: id, threadId: id, turnId: 'turn-1', harnessId: 'codex', cwd: args[args.indexOf('--cwd') + 1], parentThreadId: args[args.indexOf('--parent-thread') + 1], status: 'running', watch: { state: 'notRegistered' } }));
  `);
  await writeFile(path.join(dir, 'thread'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'host-calls.jsonl'))}, JSON.stringify({ cmd: 'thread', args }) + '\\n');
    if (args[0] === 'watch') {
      console.log(JSON.stringify({ state: 'watching', notify: args[args.indexOf('--notify') + 1] }));
    } else {
      console.log(JSON.stringify({ delivery: 'mailbox', status: 'running', watch: { state: 'afterDelivery' } }));
    }
  `);

  const handlers = new Map();
  activate({ dataDir: data, handle: (name, handler) => handlers.set(name, handler) });
  const surface = {};
  renderCrewPanel(surface, await handlers.get('panel')({ crew: true, thread: 'root-shared' }), {}, { mode: 'rail' });
  assert.match(surface.innerHTML, /cc-panel-shared/);
  assert.match(surface.innerHTML, /Shared resources/);
  assert.match(surface.innerHTML, /Rules are shared with all coordinators and executors/);
  assert.match(surface.innerHTML, /Stand Operator/);
  assert.match(surface.innerHTML, />shared</);

  async function runHelper(caller, args) {
    const { stdout } = await execute(process.execPath, [helper, '--data-dir', data, ...args], {
      windowsHide: true, cwd: dir,
      env: { ...process.env, CODEXHOST_THREAD_ID: caller, CODEX_THREAD_ID: caller, CODEXHOST_CLI_PATH: process.execPath },
    });
    return JSON.parse(stdout);
  }

  await runHelper('root-shared', ['progress', '--thread', 'root-shared', '--data-json', JSON.stringify({ kind: 'running', step: 'subfeatures', completed: [] })]);
  await runHelper('root-shared', ['dispatch', '--thread', 'root-shared', '--subfeature', '1', '--data-json', JSON.stringify({ brief: 'Do part 1' })]);
  const ctx1 = await runHelper('sub-1', ['part-read', '--thread', 'root-shared', '--subfeature', '1']);
  assert.equal(ctx1.sharedRoles.length, 1);
  assert.equal(ctx1.sharedRoles[0].id, sharedRole.id);
  assert.equal(ctx1.sharedRoles[0].sharedRules, sharedRole.sharedRules);
  assert.match(ctx1.coordinatorReminder, /Stand Operator/);

  // Launching a stage executor automatically informs it about enabled shared roles and to ask its coordinator instead of touching them directly.
  const devLaunch = await runHelper('sub-1', ['launch-executor', '--thread', 'root-shared', '--subfeature', '1', '--stage', '1/development', '--task', 'Implement part 1']);
  assert.equal(devLaunch.threadId, 'dev-1');

  // First call from subfeature 1 launches shared role under root-shared with --watch false and registers watch for sub-1.
  const firstCall = await runHelper('sub-1', ['call-shared', '--thread', 'root-shared', '--subfeature', '1', '--role', sharedRole.id, '--task', 'Run smoke test on stand']);
  assert.equal(firstCall.threadId, 'shared-stand-thread');
  assert.equal(firstCall.resumed, false);
  assert.equal(firstCall.watch.state, 'watching');
  assert.equal(firstCall.watch.notify, 'sub-1');

  // Second call from main coordinator reuses the SAME shared thread via mailbox with watch.
  const secondCall = await runHelper('root-shared', ['call-shared', '--thread', 'root-shared', '--role', sharedRole.id, '--task', 'Check stand status']);
  assert.equal(secondCall.threadId, 'shared-stand-thread');
  assert.equal(secondCall.resumed, true);
  assert.equal(secondCall.delivery, 'mailbox');
  assert.equal(secondCall.watch.state, 'afterDelivery');

  // Non-shared role cannot be called via call-shared.
  await assert.rejects(
    runHelper('sub-1', ['call-shared', '--thread', 'root-shared', '--subfeature', '1', '--role', 'developer', '--task', 'Nope']),
    /not an enabled shared role/,
  );

  const calls = (await readFile(path.join(dir, 'host-calls.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  const coordLaunch = calls.find((c) => c.cmd === 'delegate' && c.args[c.args.indexOf('--task-name') + 1].startsWith('Coordinator'));
  assert.match(coordLaunch.taskContent, /Stand Operator/);
  assert.match(coordLaunch.taskContent, /Request a slot \(s1\.\.s3\)/);
  const devCall = calls.find((c) => c.cmd === 'delegate' && c.args[c.args.indexOf('--task-name') + 1].startsWith('Developer'));
  assert.match(devCall.taskContent, /Shared resources in this Crew run/);
  assert.match(devCall.taskContent, /Stand Operator/);
  assert.match(devCall.taskContent, /Request a slot \(s1\.\.s3\)/);
  assert.doesNotMatch(devCall.taskContent, /Do not access or operate resources owned by these shared roles directly/);
  const sharedLaunches = calls.filter((c) => c.cmd === 'delegate' && c.args[c.args.indexOf('--task-name') + 1].startsWith('Stand Operator'));
  assert.equal(sharedLaunches.length, 1);
  assert.equal(sharedLaunches[0].args[sharedLaunches[0].args.indexOf('--parent-thread') + 1], 'root-shared');
  assert.equal(sharedLaunches[0].args[sharedLaunches[0].args.indexOf('--watch') + 1], 'false');
  const watchCalls = calls.filter((c) => c.cmd === 'thread' && c.args[0] === 'watch');
  assert.equal(watchCalls.length, 1);
  assert.equal(watchCalls[0].args[watchCalls[0].args.indexOf('--notify') + 1], 'sub-1');
  const sendCalls = calls.filter((c) => c.cmd === 'thread' && c.args[0] === 'send' && c.args[1] === 'shared-stand-thread');
  assert.equal(sendCalls.length, 1);
  assert.equal(sendCalls[0].args[sendCalls[0].args.indexOf('--mailbox') + 1], 'true');
  assert.equal(sendCalls[0].args[sendCalls[0].args.indexOf('--watch') + 1], 'true');
});

test('nested subfeature coordinators support parallel waves and isolated launch-executor scopes', async (t) => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-nested-parallel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  const plan = checkedCrewPlan({ ...draft, parallel: false, subfeatures: ['Platform'] }, defaultCrewLibrary());
  const journal = path.join(dir, 'status.md');
  await writeFile(journal, '# Nested parallel run');
  const w1 = path.join(dir, 'tree-1-1');
  const w2 = path.join(dir, 'tree-1-2');
  await mkdir(w1);
  await mkdir(w2);
  const delegateStub = `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'calls.jsonl'))}, JSON.stringify(args) + '\\n');
    const name = args[args.indexOf('--task-name') + 1] || '';
    const match = name.match(/Coordinator · ([\\d.]+)/);
    const id = match ? 'coord-' + match[1].replaceAll('.', '-') : 'exec-' + (args[args.indexOf('--request-id') + 1] || 'x');
    console.log(JSON.stringify({ thread: id, threadId: id, turnId: 'turn-1', harnessId: 'codex', cwd: args[args.indexOf('--cwd') + 1], parentThreadId: args[args.indexOf('--parent-thread') + 1], status: 'running', watch: { state: 'watching' } }));
  `;
  for (const target of [dir, w1, w2]) {
    await writeFile(path.join(target, 'delegate'), delegateStub);
    await writeFile(path.join(target, 'thread'), 'console.log(JSON.stringify({ delivery: "mailbox" }));');
  }
  const feature = { crew: plan, workspace: dir, journal, title: 'Nested parallel', runId: 'nested-par' };
  await writeJson(featureFiles(data, 'root-np').feature, feature);
  async function cli(caller, args) {
    const { stdout } = await execute(process.execPath, [helper, '--thread', 'root-np', '--data-dir', data, ...args], {
      windowsHide: true, cwd: dir,
      env: { ...process.env, CODEXHOST_THREAD_ID: caller, CODEX_THREAD_ID: caller, CODEXHOST_CLI_PATH: process.execPath },
    });
    return JSON.parse(stdout);
  }
  await cli('root-np', ['progress', '--data-json', JSON.stringify({ kind: 'running', step: 'subfeatures', completed: [] })]);
  await cli('root-np', ['dispatch', '--subfeature', '1', '--data-json', JSON.stringify({ brief: 'Platform' })]);
  await cli('coord-1', ['part-split', '--subfeature', '1', '--data-json', JSON.stringify(['UI', 'API'])]);
  await cli('coord-1', ['part-progress', '--subfeature', '1', '--data-json', JSON.stringify({ kind: 'running', step: 'subfeatures', completed: [] })]);
  await assert.rejects(
    cli('coord-1', ['schedule', '--subfeature', '1', '--data-json', JSON.stringify({
      waves: [[1, 2]], architect: 'arch-1', reason: 'Independent', report: '02-decisions.md', workspaces: { 1: dir, 2: w2 },
    })]),
    /non-overlapping/,
  );
  await cli('coord-1', ['schedule', '--subfeature', '1', '--data-json', JSON.stringify({
    waves: [[1, 2]], architect: 'arch-1', reason: 'Separate checkouts', report: '02-decisions.md', workspaces: { 1: w1, 2: w2 },
  })]);
  await Promise.all([
    cli('coord-1', ['dispatch', '--subfeature', '1.1', '--data-json', JSON.stringify({ brief: 'UI part' })]),
    cli('coord-1', ['dispatch', '--subfeature', '1.2', '--data-json', JSON.stringify({ brief: 'API part' })]),
  ]);
  const exec1 = await cli('coord-1-1', ['launch-executor', '--subfeature', '1.1', '--stage', '1.1/development', '--task', 'Build UI']);
  const exec2 = await cli('coord-1-2', ['launch-executor', '--subfeature', '1.2', '--stage', '1.2/development', '--task', 'Build API']);
  assert.notEqual(exec1.threadId, exec2.threadId);
  assert.match(exec1.threadId, /part-1-1-developer/);
  assert.match(exec2.threadId, /part-1-2-developer/);
});

test('coordinator provider, model and thinking are persisted, auto-detected for existing chats, and inherited by subfeature dispatch', async (t) => {
  const dir = await mkdtemp(path.join(await realpath(os.tmpdir()), 'crew-coord-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  const library = defaultCrewLibrary();
  const neon = { harness: 'antigravity', model: 'gemini-4-neon', thinking: 'xhigh' };

  const cfg = crewConfiguration({ ...draft, coordinator: neon }, library);
  assert.deepEqual(cfg.coordinator, neon);
  assert.throws(() => checkedCrewPlan({ ...draft, coordinator: { harness: 'antigravity', model: '' } }, library), /Coordinator/);

  const plan = checkedCrewPlan({ ...draft, parallel: false, coordinator: neon, subfeatures: ['Part 1'] }, library);
  assert.deepEqual(plan.coordinator, neon);

  // Verify backend launch passes coordinator harness/model/thinking and detects existing chat models.
  const hostCalls = [];
  const handlers = new Map();
  activate({ dataDir: data, extensionDir: fileURLToPath(new URL('..', import.meta.url)), handle: (name, handler) => handlers.set(name, handler) }, async (exe, args) => {
    hostCalls.push(args);
    if (args[0] === 'harness' && args[1] === 'list') return { stdout: JSON.stringify({ harnesses: ['codex', 'antigravity'] }) };
    if (args[0] === 'harness' && args[1] === 'inspect') {
      return { stdout: JSON.stringify({
        status: 'ready',
        defaultModel: args[2] === 'antigravity' ? 'gemini-4-neon' : 'fixture',
        models: args[2] === 'antigravity'
          ? [{ id: 'gemini-4-neon', label: 'Gemini 4 Neon', thinking: ['high', 'xhigh'] }]
          : [{ id: 'fixture', label: 'Fixture', thinking: ['high'] }],
      }) };
    }
    if (args[0] === 'thread' && args[1] === 'read') {
      return { stdout: JSON.stringify({ threadId: args[2], harnessId: 'antigravity', cwd: dir, title: 'Existing Neon chat', status: 'completed' }) };
    }
    if (args[0] === 'thread' && args[1] === 'list') {
      return { stdout: JSON.stringify({ threads: [{ threadId: 'existing-neon', harnessId: 'antigravity', model: 'gemini-4-neon', thinking: 'xhigh' }] }) };
    }
    if (args[0] === 'thread' && args[1] === 'send') {
      return { stdout: JSON.stringify({ delivery: 'started', threadId: args[2] }) };
    }
    return { stdout: JSON.stringify({ thread: 'codex://threads/new-neon-coord' }) };
  });

  const detected = await handlers.get('crewThreadModel')({ workspace: dir, thread: 'existing-neon' });
  assert.deepEqual(detected, neon);

  const launchId = '11111111-2222-4333-8444-555555555555';
  const neonDraft = { ...draft, parallel: false, coordinator: neon, subfeatures: ['Part 1'] };
  let res = await handlers.get('launch')({ workspace: dir, requestId: launchId, plan: neonDraft });
  while (res.status === 'pending') {
    await new Promise((r) => setTimeout(r, 20));
    res = await handlers.get('launchStatus')({ requestId: launchId });
  }
  assert.equal(res.status, 'ready');
  const mainLaunch = hostCalls.find((args) => args[0] === 'delegate' && args[1] === 'start');
  assert.equal(mainLaunch[mainLaunch.indexOf('--harness') + 1], 'antigravity');
  assert.equal(mainLaunch[mainLaunch.indexOf('--model') + 1], 'gemini-4-neon');
  assert.equal(mainLaunch[mainLaunch.indexOf('--thinking') + 1], 'xhigh');

  // Verify existing chat without explicit plan.coordinator inherits its harness/model/thinking into launch.json.
  const existingLaunchId = '22222222-3333-4444-8555-666666666666';
  const draftWithoutCoord = { ...draft, parallel: false, subfeatures: ['Part 1'] };
  res = await handlers.get('launch')({ workspace: dir, requestId: existingLaunchId, coordinatorThread: 'existing-neon', plan: draftWithoutCoord });
  while (res.status === 'pending') {
    await new Promise((r) => setTimeout(r, 20));
    res = await handlers.get('launchStatus')({ requestId: existingLaunchId });
  }
  assert.equal(res.status, 'ready');
  const savedExisting = JSON.parse(await readFile(path.join(data, 'crew-launches', existingLaunchId, 'launch.json'), 'utf8'));
  assert.deepEqual(savedExisting.plan.coordinator, neon);

  // Verify subfeature and nested dispatch inherit plan.coordinator (--harness/--model/--thinking).
  const journal = path.join(dir, 'status.md');
  await writeFile(journal, '# Neon coordinator run');
  const feature = { crew: { ...plan, modelInfo: { _coordinator: { label: 'Gemini 4 Neon', levels: ['high', 'xhigh'] } } }, workspace: dir, journal, title: 'Neon run', runId: 'neon-run' };
  await writeJson(featureFiles(data, 'root-neon').feature, feature);
  await writeFile(path.join(dir, 'delegate'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(path.join(dir, 'dispatch-calls.jsonl'))}, JSON.stringify(args) + '\\n');
    const name = args[args.indexOf('--task-name') + 1] || '';
    const match = name.match(/Coordinator · ([\\d.]+)/);
    const id = 'coord-' + (match ? match[1].replaceAll('.', '-') : 'x');
    console.log(JSON.stringify({ thread: id, watch: { state: 'notRegistered' } }));
  `);
  await writeFile(path.join(dir, 'thread'), 'console.log(JSON.stringify({ delivery: "mailbox" }));');
  const surface = {};
  renderCrewPanel(surface, await handlers.get('panel')({ crew: true, thread: 'root-neon' }), {}, { mode: 'rail' });
  assert.match(surface.innerHTML, /Coordinator/);
  assert.match(surface.innerHTML, /Gemini 4 Neon/);

  async function cli(caller, args) {
    const { stdout } = await execute(process.execPath, [helper, '--thread', 'root-neon', '--data-dir', data, ...args], {
      windowsHide: true, cwd: dir,
      env: { ...process.env, CODEXHOST_THREAD_ID: caller, CODEX_THREAD_ID: caller, CODEXHOST_CLI_PATH: process.execPath },
    });
    return JSON.parse(stdout);
  }
  await cli('root-neon', ['progress', '--data-json', JSON.stringify({ kind: 'running', step: 'subfeatures', completed: [] })]);
  await cli('root-neon', ['dispatch', '--subfeature', '1', '--data-json', JSON.stringify({ brief: 'Part 1' })]);
  await cli('coord-1', ['part-split', '--subfeature', '1', '--data-json', JSON.stringify(['Sub 1'])]);
  await cli('coord-1', ['part-progress', '--subfeature', '1', '--data-json', JSON.stringify({ kind: 'running', step: 'subfeatures', completed: [] })]);
  await cli('coord-1', ['dispatch', '--subfeature', '1.1', '--data-json', JSON.stringify({ brief: 'Sub 1' })]);

  const dispatched = (await readFile(path.join(dir, 'dispatch-calls.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
  assert.equal(dispatched.length, 2);
  for (const args of dispatched) {
    assert.equal(args[args.indexOf('--harness') + 1], 'antigravity');
    assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon');
    assert.equal(args[args.indexOf('--thinking') + 1], 'xhigh');
  }
});
