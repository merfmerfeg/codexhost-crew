import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { activate } from '../backend.mjs';
import { crewConfiguration, currentCrewLibrary, defaultCrewLibrary } from '../crew-library.mjs';
import { checkedCrewPlan, crewSteps } from '../crew-model.mjs';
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
      await report(2, { kind: 'waiting', step: '2/development', waiting: 'Confirm the service version', completed: [] });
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
    assert.equal(sent[sent.indexOf('--watch') + 1], 'true');
    assert.match(sent[sent.indexOf('--task') + 1], /part-read/);
    assert.equal(incomingMessages(sent[sent.indexOf('--task') + 1]).entries[0].thread, 'root-fixture');
    assert.deepEqual(await dispatch(1), { thread: 'child-1', resumed: true });
    assert.equal((await readFile(path.join(workspaces[1], 'calls.jsonl'), 'utf8')).trim().split('\n').length, 1);
    const selected = await cli('child-1', 'part-read', 1);
    assert.equal(selected.maxIterations, maxIterations);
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
    const after = await root('progress', null, { kind: 'running', step: 'cleanup', completed: [] });
    assert.deepEqual(after.completed, ['1/development', '2/development', '3/development']);
    assert.deepEqual((await panel()).parts.map(part => part.progress.kind), ['done', 'done', 'done']);
    assert.deepEqual(crewSteps(plan).map(s => s.key), [...after.completed, 'cleanup']);
  });
}
