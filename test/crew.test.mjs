import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { activate } from '../backend.mjs';
import { checkedCrewLibrary, crewConfiguration, defaultCrewLibrary, replaceCrewRole } from '../crew-library.mjs';
import { checkedCrewPlan, crewAttachmentChunk, crewFallbackName, crewPresets, crewRoleTaskNames, crewSnapshot, crewStages, crewSteps } from '../crew-model.mjs';
import { startsCrewDevelopment } from '../crew-titles.mjs';

const execute = promisify(execFile);
const extensionDir = fileURLToPath(new URL('..', import.meta.url));
const selection = { harness: 'codex', model: 'gpt-fixture', thinking: 'high' };
const customRole = { id: 'role-3fc08808-cffa-4757-809f-78854d01cc84', label: 'Accessibility tester', icon: 'accessibility',
  prompt: 'Check keyboard access.\n  Preserve this wording.\n' };
const customStage = { id: 'stage-445fa197-b4ca-4401-8f89-e951808721ee', label: 'Keyboard check',
  role: customRole.id, group: 'each', prompt: 'Tab through new controls.\n' };

async function waitFor(check) {
  for (let tries = 0; tries < 300; tries++) {
    const result = await check();
    if (result) return result;
    await delay(20);
  }
  assert.fail('Timed out waiting for the Crew fixture');
}

function launchAndWait(handlers) {
  return async (params) => {
    let result = await handlers.get('launch')(params);
    if (result.status === 'pending') {
      result = await waitFor(async () => {
        const status = await handlers.get('launchStatus')({ requestId: params.requestId });
        return status.status !== 'pending' && status;
      });
    }
    if (result.status === 'failed') throw new Error(result.message);
    assert.equal(result.status, 'ready');
    return { thread: result.thread, name: result.name };
  };
}

function draft(presetId, subfeatures = []) {
  const preset = crewPresets.find(({ id }) => id === presetId);
  const assignments = Object.fromEntries(crewStages.filter(({ id }) => preset.stages.includes(id))
    .map(({ id, role }) => [id, role]));
  const enabledRoles = [...new Set(Object.values(assignments).filter((role) => role !== 'user'))];
  return { description: '\nOffline drafts sync\nStore drafts offline.', assignments, enabledRoles,
    team: Object.fromEntries(enabledRoles.map((role) => [role, selection])), split: preset.split, subfeatures };
}

test('Crew runs a bug fix with exactly its four selected stages and three roles', () => {
  const plan = checkedCrewPlan(draft('bug'));
  assert.deepEqual(plan.enabledRoles, ['developer', 'reviewer', 'tester']);
  assert.deepEqual(crewSteps(plan).map(({ key }) => key), ['development', 'review', 'testing', 'cleanup']);
  assert.throws(() => checkedCrewPlan({ ...draft('bug'), enabledRoles: ['developer', 'tester'] }), /Code review/);
  assert.throws(() => checkedCrewPlan({ ...draft('bug'), assignments: {} }), /at least one stage/);
  assert.throws(() => crewSnapshot(plan, { kind: 'running', step: 'architecture', completed: [] }, null), /current Crew plan/);
});

test('iteration limits survive preset and last-run restoration, with three rounds for older plans', () => {
  const library = defaultCrewLibrary();
  const old = draft('bug');
  assert.equal(checkedCrewPlan(old).maxIterations, 3);
  assert.equal(crewConfiguration(old, library).maxIterations, 3);
  for (const maxIterations of [1, 7, null]) {
    const entry = { ...old, id: 'saved-abc', label: 'Rounds', maxIterations };
    library.presets = [entry];
    const [preset] = checkedCrewLibrary(library).presets;
    const restored = crewConfiguration(JSON.parse(JSON.stringify(preset)), library);
    assert.equal(restored.maxIterations, maxIterations);
    assert.equal(checkedCrewPlan({ ...old, ...restored }, library).maxIterations, maxIterations);
  }
  for (const maxIterations of [0, -1, 1.5, '2', false, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => checkedCrewPlan({ ...old, maxIterations }), /Max iterations/);
    assert.throws(() => crewConfiguration({ ...old, maxIterations }, library), /Max iterations/);
  }
});

test('a failed check on the last round requires a decision before rework unless unlimited', () => {
  const review = { kind: 'running', step: 'review', completed: ['development'] };
  const fix = { kind: 'running', step: 'development', completed: [], rework: { from: 'review' } };
  for (const maxIterations of [1, 3, 5]) {
    const plan = checkedCrewPlan({ ...draft('bug'), maxIterations });
    const last = crewSnapshot(plan, { ...review, round: maxIterations });
    assert.throws(() => crewSnapshot(plan, { ...fix, round: maxIterations + 1 }, last), /Iteration limit/);
    assert.throws(() => crewSnapshot(plan, fix, last), /Iteration limit/);
    assert.throws(() => crewSnapshot(plan, { ...fix, round: 1 }, last), /Iteration limit/);
    const waiting = crewSnapshot(plan, { ...review, kind: 'waiting', round: maxIterations, waiting: 'Continue?' }, last);
    assert.equal(waiting.kind, 'waiting');
    assert.equal(crewSnapshot(plan, { ...fix, round: 1 }, waiting).round, 1);
  }
  const unlimited = checkedCrewPlan({ ...draft('bug'), maxIterations: null });
  const fourth = crewSnapshot(unlimited, fix, crewSnapshot(unlimited, { ...review, round: 3 }));
  assert.equal(fourth.round, 4);
  assert.equal(crewSnapshot(unlimited, fix, fourth).round, 4);
  assert.equal(crewSnapshot(unlimited, review, fourth).round, 4);
});

test('Crew schedules shared stages once and repeats selected per-subfeature stages in order', () => {
  const plan = checkedCrewPlan(draft('large', ['Drafts queue', 'Sync conflict resolution']));
  assert.deepEqual(crewSteps(plan).map(({ key }) => key), [
    'research', 'architecture', '1/development', '1/review', '1/architecture-review', '1/testing',
    '2/development', '2/review', '2/architecture-review', '2/testing', 'cleanup', 'acceptance',
  ]);
  const state = crewSnapshot(plan, {
    kind: 'running', step: '2/development', round: 2, completed: ['research', '1/testing', '2/development'],
    rework: { from: '2/review', reason: 'Resolve concurrent writes.' },
  }, null, '2026-12-01T09:00:00.000Z');
  assert.deepEqual(state.completed, ['research', '1/testing']);
  assert.equal(state.rework.from, '2/review');
  assert.equal(crewSnapshot(plan, { kind: 'running', step: '1/development', completed: [] }, state).round, 1);
  assert.equal(state.history.length, 1);
  assert.throws(() => checkedCrewPlan(draft('large', ['Same', 'same'])), /different name/);
});

test('Crew fallback drops greetings and task introductions and stays short', () => {
  assert.equal(crewFallbackName('Привет!\nНам с тобой надо исправить поиск по цвету. Добавь тест.'), 'Исправить поиск по цвету');
  assert.equal(crewFallbackName('Hey, could you please fix the login page? Update the docs.'), 'Fix the login page');
  assert.equal(crewFallbackName('Нужно добавить удобный доступ к настройкам аккаунта и профиля.'), 'Добавить удобный доступ к настройкам аккаунта');
});

test('Crew names children from saved role labels and model IDs within the Host limit', () => {
  const plan = checkedCrewPlan(draft('bug'));
  assert.deepEqual(crewRoleTaskNames(plan), {
    developer: 'Developer · gpt-fixture', reviewer: 'Reviewer · gpt-fixture', tester: 'Tester · gpt-fixture',
  });
  const model = 'a'.repeat(105) + '🌟'.repeat(15);
  const title = crewRoleTaskNames({ roles: [customRole], team: { [customRole.id]: { ...selection, model } } })[customRole.id];
  assert.equal(title.length, 120);
  assert.match(title, /^Accessibility tester · a+…$/u);
  const reviewOnly = { ...plan, stages: [{ id: 'review', role: 'reviewer' }] };
  assert.equal(startsCrewDevelopment(reviewOnly, { kind: 'running', step: 'review' }, null), true);
});

test('an upgrade refreshes untouched prompts and preserves saved overrides across later edits', async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'crew-prompts-test-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const handlers = new Map();
  activate({ dataDir, extensionDir, handle: (name, handler) => handlers.set(name, handler) });
  const read = handlers.get('crewLibrary');
  const save = handlers.get('saveCrewLibrary');
  const fresh = await read();
  const old = structuredClone(fresh);
  delete old.promptVersion;
  old.revision = 7;
  const oldDeveloper = 'Implement the confirmed scope under the project rules. Keep changes focused, verify the result, and report the affected files and revision.';
  const oldReview = 'Check the task or subfeature against the confirmed scope and project rules. Record findings, test gaps, and a clear review verdict.';
  old.roles.find(role => role.id === 'developer').prompt = oldDeveloper;
  old.stages.find(stage => stage.id === 'review').prompt = oldReview;
  old.roles.find(role => role.id === 'tester').prompt = '';
  old.stages.find(stage => stage.id === 'testing').prompt = 'Check our supported clients.';
  old.roles.push(customRole);
  old.stages.push(customStage);
  await writeFile(path.join(dataDir, 'crew-library.json'), JSON.stringify(old));

  const updated = await read();
  assert.equal(updated.revision, 8);
  assert.deepEqual(await read(), updated);
  assert.deepEqual(updated.roles.find(role => role.id === 'developer'), fresh.roles.find(role => role.id === 'developer'));
  assert.deepEqual(updated.stages.find(stage => stage.id === 'review'), fresh.stages.find(stage => stage.id === 'review'));
  assert.equal(updated.roles.find(role => role.id === 'tester').prompt, '');
  assert.equal(updated.stages.find(stage => stage.id === 'testing').prompt, 'Check our supported clients.');
  assert.deepEqual(updated.roles.at(-1), customRole);
  assert.deepEqual(updated.stages.at(-1), customStage);
  await assert.rejects(save(old), /changed in another window/);
  updated.roles.find(role => role.id === 'developer').prompt = oldDeveloper;
  const edited = await save(updated);
  assert.equal(edited.roles.find(role => role.id === 'developer').prompt, oldDeveloper);
  assert.deepEqual(await read(), edited);
});

test('replacing a custom role updates stage defaults, saved presets and the open launch draft', () => {
  const library = defaultCrewLibrary();
  const current = { assignments: { review: customRole.id }, team: { [customRole.id]: selection } };
  library.roles.push(customRole);
  library.stages.push({ ...customStage });
  library.presets.push({ id: 'saved-1', label: 'Keyboard check', ...structuredClone(current) });
  replaceCrewRole(library, current, customRole.id, 'tester');
  const saved = checkedCrewLibrary(library);
  assert.ok(!saved.roles.some(({ id }) => id === customRole.id));
  assert.equal(saved.stages.find(({ id }) => id === customStage.id).role, 'tester');
  assert.equal(saved.presets[0].assignments.review, 'tester');
  assert.deepEqual(saved.presets[0].team, { tester: selection });
  assert.deepEqual(current.assignments, { review: 'tester' });
  assert.deepEqual(current.team, { tester: selection });
  assert.equal(saved.stages.at(-1).id, 'acceptance');
  saved.stages.at(-1).role = 'developer';
  assert.throws(() => checkedCrewLibrary(saved), /Acceptance/);
});

test('launcher persists the Crew plan before submitting and the coordinator can claim and approve a deferred split', async () => {
  const temp = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temp, 'crew-launch-test-'));
  const dataDir = path.join(directory, 'host-extension-data', 'big-feature-panel');
  const workspace = path.join(directory, 'project');
  const handlers = new Map();
  const requestId = 'c9a982ae-82fb-463e-ad4d-fc41dc063927';
  const fallbackId = 'fab20f14-350c-45e9-b58f-8f8105f3c66c';
  const imageBytes = randomBytes(crewAttachmentChunk + 32);
  const localName = 'Offline drafts sync';
  const generatedName = 'Sync offline drafts and resolve conflicts';
  const refinedName = 'Restore offline drafts after reconnecting';
  const hostNames = new Map();
  const hostCalls = [];
  const titleRelease = Promise.withResolvers();
  const delegateRelease = Promise.withResolvers();
  let reachedDelegate = false;
  const descriptorToken = randomBytes(32).toString('hex');
  const clientChannel = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { method, params } = JSON.parse(Buffer.concat(chunks));
    if (request.method !== 'POST' || request.url !== '/v1/rpc' || request.headers.authorization !== 'Bearer ' + descriptorToken) {
      response.writeHead(401).end();
      return;
    }
    hostCalls.push({ method, params });
    let result = null;
    if (method === 'thread/read') result = { thread: { name: hostNames.get(params.threadId) } };
    if (method === 'codexhost/thread/title/generate') {
      if (params.prompt.startsWith(localName)) {
        await titleRelease.promise;
        result = generatedName;
      } else if (params.prompt.startsWith('Привет!')) {
        response.writeHead(503).end();
        return;
      } else {
        result = refinedName;
      }
    }
    if (method === 'thread/name/set') {
      hostNames.set(params.threadId, params.name);
      result = {};
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result }));
  });
  let launches = 0;
  let messageFile;
  let helper;
  const cliAs = async (thread, ...args) => {
    const { stdout } = await execute(process.execPath, [helper, '--data-dir', dataDir, ...args], {
      cwd: workspace, windowsHide: true, env: { ...process.env, CODEXHOST_DATA_DIR: workspace, CODEXHOST_THREAD_ID: thread, CODEX_THREAD_ID: thread },
    });
    return JSON.parse(stdout);
  };
  const cli = (...args) => cliAs('fixture-coordinator', ...args);
  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspace);
    const clients = path.join(directory, 'client-hosts');
    await mkdir(clients);
    await new Promise((resolve) => clientChannel.listen(0, '127.0.0.1', resolve));
    await writeFile(path.join(clients, 'host-' + process.pid + '.json'), JSON.stringify({
      version: 1, owner: 'service', pid: process.pid, port: clientChannel.address().port, token: descriptorToken, startedAt: Date.now(),
    }), { mode: 0o600 });
    await writeFile(path.join(dataDir, 'host-cli.json'), JSON.stringify({ executable: 'fixture-host' }));
    const runHost = async (executable, args, options) => {
      assert.equal(executable, 'fixture-host');
      if (args[0] === 'harness') {
        if (args[1] === 'list') return { stdout: JSON.stringify({ harnesses: ['codex', 'offline'] }) };
        assert.deepEqual(args.slice(3, 5), ['--cwd', workspace]);
        const catalog = args[2] === 'codex' ? {
          status: 'ready', defaultModel: selection.model,
          models: [{ id: selection.model, label: 'Fixture Model', thinking: ['medium', 'high'] }, { id: 'fixture-minimal' }],
        } : { status: 'unavailable' };
        return { stdout: JSON.stringify(catalog) };
      }
      launches += 1;
      messageFile = args[args.indexOf('--task-file') + 1];
      if (args.includes(fallbackId)) {
        assert.equal(args[args.indexOf('--task-name') + 1], 'Crew · Исправить поиск файлов');
        hostNames.set('fixture-fallback', 'Crew · Исправить поиск файлов');
        const record = JSON.parse(await readFile(path.join(dataDir, 'crew-launches', fallbackId, 'launch.json'), 'utf8'));
        assert.equal(record.plan.name, 'Исправить поиск файлов');
        return { stdout: '{"thread":"codex://threads/fixture-fallback"}' };
      }
      assert.deepEqual(args, [
        'delegate', 'start', '--harness', 'codex', '--cwd', workspace,
        '--task-name', 'Crew · ' + localName, '--task-file', messageFile, '--request-id', requestId, '--format', 'compact',
      ]);
      assert.equal(options.env.CODEX_THREAD_ID, undefined);
      assert.equal(options.env.CODEXHOST_THREAD_ID, undefined);
      const prompt = await readFile(messageFile, 'utf8');
      const command = prompt.split('\n').find((line) => line.includes(' claim --launch '));
      const [node, script, option, suppliedDir] = [...command.matchAll(/'([^']+)'/g)].map((part) => part[1]);
      assert.equal(node, process.execPath);
      assert.equal(option, '--data-dir');
      assert.equal(suppliedDir, dataDir);
      assert.match(command, /claim --launch c9a982ae-/);
      assert.match(prompt, /Present the selected plan and wait for my confirmation/);
      helper = script;
      assert.match(path.relative(dataDir, helper), /^coordinator[/\\][a-f\d]{24}[/\\]tools[/\\]feature\.mjs$/);
      assert.match(await readFile(path.join(path.dirname(helper), '../skill/crew/SKILL.md'), 'utf8'), /name: crew/);
      const claimed = await cli('claim', '--launch', requestId);
      assert.equal(claimed.crew.name, localName);
      assert.equal(claimed.crew.slug, 'offline-drafts-sync');
      assert.equal(claimed.crew.maxIterations, null);
      assert.deepEqual(claimed.crew.subfeatures, []);
      assert.equal(claimed.crew.team.researcher.model, 'gpt-fixture');
      assert.equal(claimed.roleTaskNames[customRole.id], 'Accessibility tester · gpt-fixture');
      assert.deepEqual(claimed.crew.roles.find(({ id }) => id === customRole.id), customRole);
      assert.deepEqual(claimed.crew.stages.find(({ id }) => id === customStage.id), customStage);
      assert.equal(await readFile(claimed.attachments[0].file, 'utf8'), 'reference');
      assert.equal(claimed.attachments[1].name, 'mockup.png');
      assert.deepEqual(await readFile(claimed.attachments[1].file), imageBytes);
      hostNames.set('fixture-coordinator', 'Crew · ' + localName);
      reachedDelegate = true;
      await delegateRelease.promise;
      return { stdout: JSON.stringify({ thread: 'codex://threads/fixture-coordinator' }) };
    };
    activate({
      dataDir, extensionDir, handle: (name, handler) => handlers.set(name, handler),
    }, runHost);
    const crewModels = handlers.get('crewModels');
    const results = await Promise.all(['codex', 'offline'].map((harness) => crewModels({ workspace, harness })));
    assert.doesNotThrow(() => JSON.stringify(results, (key, value) => {
      assert.notEqual(value, undefined, key + ' must be a JSON value for Host IPC');
      return value;
    }));
    assert.equal(results[0].ready, true);
    assert.equal(results[0].defaultThinking, '');
    assert.equal(results[0].models[1].label, 'fixture-minimal');
    assert.equal(results[1].ready, false);
    assert.deepEqual(results[1].models, []);
    const readLibrary = handlers.get('crewLibrary');
    const saveLibrary = handlers.get('saveCrewLibrary');
    const migrate = handlers.get('migrateCrewPresets');
    const imported = { presets: [{ label: 'My preset', ...draft('bug') }] };
    const initial = await migrate(imported);
    assert.deepEqual(await migrate(imported), initial);
    assert.equal(initial.presets[0].assignments.review, 'reviewer');
    assert.equal(initial.presets[0].maxIterations, 3);
    const library = structuredClone(initial);
    library.roles.push(customRole);
    library.stages.splice(4, 0, customStage);
    let saved = await saveLibrary(library);
    assert.deepEqual(await readLibrary(), saved);
    await assert.rejects(saveLibrary(library), /changed in another window/);
    const presetResult = await handlers.get('saveCrewPreset')({
      revision: saved.revision, entry: { ...draft('feature'), id: 'saved-abc', label: '  MY PRESET ', maxIterations: null },
    });
    assert.equal(presetResult.presetId, initial.presets[0].id);
    assert.equal(presetResult.library.presets.length, 1);
    assert.equal(presetResult.library.presets[0].label, 'MY PRESET');
    assert.equal(presetResult.library.presets[0].assignments.research, 'researcher');
    assert.equal(presetResult.library.presets[0].maxIterations, null);
    saved = presetResult.library;
    const launch = launchAndWait(handlers);
    const plan = draft('large');
    plan.maxIterations = saved.presets[0].maxIterations;
    plan.enabledRoles.push(customRole.id);
    plan.assignments[customStage.id] = customRole.id;
    plan.team[customRole.id] = selection;
    await assert.rejects(launch({ workspace, requestId: '40b31f55-cb81-4a22-9d92-4c27a7959636', libraryRevision: initial.revision, plan }), /library changed/);
    const request = { workspace, requestId, libraryRevision: saved.revision, plan, attachments: [
      { name: 'spec.md', data: Buffer.from('reference').toString('base64') },
      { name: 'mockup.png', size: imageBytes.length },
    ] };
    const chunk = (offset) => handlers.get('crewAttachmentChunk')({
      requestId, index: 1, offset, size: imageBytes.length,
      data: imageBytes.subarray(offset, offset + crewAttachmentChunk).toString('base64'),
    });
    await chunk(0);
    await chunk(0);
    await assert.rejects(launch(request), /did not finish uploading/);
    await chunk(crewAttachmentChunk);
    const queued = await Promise.all([handlers.get('launch')(request), handlers.get('launch')(request)]);
    assert.deepEqual(queued, [{ status: 'pending' }, { status: 'pending' }]);
    await waitFor(() => reachedDelegate);
    assert.deepEqual(await handlers.get('launchStatus')({ requestId }), { status: 'pending' });
    assert.deepEqual(hostCalls, []);
    delegateRelease.resolve();
    const created = { thread: 'fixture-coordinator', name: localName };
    assert.deepEqual(await launch(request), created);
    assert.equal(hostNames.get('fixture-coordinator'), 'Crew · ' + localName);
    const restarted = new Map();
    activate({ dataDir, extensionDir, handle: (name, handler) => restarted.set(name, handler) }, runHost);
    assert.deepEqual(await restarted.get('launchStatus')({ requestId }), { status: 'ready', ...created });
    titleRelease.resolve();
    await waitFor(async () => (await handlers.get('panel')({ thread: 'fixture-coordinator', crew: true }))?.title === generatedName);
    const changed = structuredClone(saved);
    changed.roles.find(({ id }) => id === customRole.id).prompt = 'Future role prompt';
    changed.stages.find(({ id }) => id === customStage.id).prompt = 'Future stage prompt';
    await saveLibrary(changed);
    await chunk(0);
    await chunk(crewAttachmentChunk);
    assert.deepEqual(await launch(request), created);
    assert.equal(launches, 1);
    assert.equal(hostCalls[1].params.prompt, 'Offline drafts sync\nStore drafts offline.');
    await assert.rejects(readFile(messageFile), { code: 'ENOENT' });
    await chunk(0);
    await chunk(crewAttachmentChunk);
    await assert.rejects(launch({ ...request, plan: draft('bug') }), /editing the plan/);
    const hasRun = handlers.get('hasRun');
    assert.equal(await hasRun({ thread: 'unrelated-thread' }), false);
    assert.equal(await hasRun({ thread: 'fixture-coordinator' }), true);
    const panel = handlers.get('panel');
    const current = await panel({ thread: 'fixture-coordinator', crew: true });
    assert.equal(current.progress.step, 'confirm');
    const journal = path.join(workspace, 'status.md');
    await writeFile(journal, '# Crew run');
    await cli('bind', '--journal', journal);
    await cli('progress', '--data-json', JSON.stringify({ kind: 'running', step: 'research', completed: [] }));
    assert.equal(hostCalls.length, 4);
    await cli('progress', '--data-json', JSON.stringify({ kind: 'waiting', step: 'split', completed: ['research'] }));
    await cli('split', '--data-json', JSON.stringify(['Drafts queue', 'Sync']));
    const confirmedScope = 'Restore queued drafts when the app reconnects.';
    const development = { kind: 'running', step: 'subfeatures', completed: ['research', 'architecture'], confirmedScope };
    await cli('progress', '--data-json', JSON.stringify(development));
    const started = await panel({ thread: 'fixture-coordinator', crew: true });
    assert.equal(started.title, refinedName);
    assert.equal(hostNames.get('fixture-coordinator'), 'Crew · ' + refinedName);
    assert.deepEqual(hostCalls.slice(4).map(({ method }) => method), ['thread/read', 'codexhost/thread/title/generate', 'thread/read', 'thread/name/set']);
    assert.equal(hostCalls[5].params.prompt, confirmedScope + '\nDrafts queue · Sync');
    await cli('progress', '--data-json', JSON.stringify(development));
    assert.equal(hostCalls.length, 8);
    assert.deepEqual(started.crew.subfeatures, ['Drafts queue', 'Sync']);
    assert.equal(started.crew.maxIterations, null);
    assert.equal(started.progress.step, 'subfeatures');
    assert.equal(started.progress.version, 2);
    assert.equal(started.crew.roles.find(({ id }) => id === customRole.id).prompt, customRole.prompt);
    assert.deepEqual(crewSteps(started.crew).map(({ key }) => key), [
      'research', 'architecture', '1/development', '1/review', '1/' + customStage.id, '1/architecture-review', '1/testing',
      '2/development', '2/review', '2/' + customStage.id, '2/architecture-review', '2/testing', 'cleanup', 'acceptance',
    ]);
    const fallbackPlan = {
      ...draft('large', ['Фильтры поиска', 'Обработка пустого результата']),
      description: 'Привет!\nНам с тобой надо исправить поиск файлов. Ещё нужно обработать пустой результат.',
    };
    const fallback = { workspace, requestId: fallbackId, plan: fallbackPlan };
    assert.deepEqual(await launch(fallback), { thread: 'fixture-fallback', name: 'Исправить поиск файлов' });
    assert.deepEqual(await launch(fallback), { thread: 'fixture-fallback', name: 'Исправить поиск файлов' });
    await waitFor(() => hostCalls.some(({ params }) => params.prompt?.startsWith('Привет!')));
    const fallbackFolder = path.join(workspace, 'manual-title');
    await mkdir(fallbackFolder);
    const fallbackJournal = path.join(fallbackFolder, 'status.md');
    await writeFile(fallbackJournal, '# Crew run');
    await cliAs('fixture-fallback', 'claim', '--launch', fallbackId);
    await cliAs('fixture-fallback', 'bind', '--journal', fallbackJournal);
    hostNames.set('fixture-fallback', 'User title');
    await cliAs('fixture-fallback', 'progress', '--data-json', JSON.stringify({ ...development, step: '1/development' }));
    assert.equal(hostNames.get('fixture-fallback'), 'User title');
    assert.deepEqual(hostCalls.slice(8).map(({ method }) => method), ['thread/read', 'codexhost/thread/title/generate', 'thread/read']);
  } finally {
    delegateRelease.resolve();
    titleRelease.resolve();
    clientChannel.close();
    const target = await realpath(directory);
    assert.equal(path.dirname(target), temp);
    assert.match(path.basename(target), /^crew-launch-test-/);
    await rm(target, { recursive: true, force: true });
  }
});

for (const scenario of ['queued', 'unconfirmed delivery', 'mailbox full']) test('launch in an existing chat handles ' + scenario, async () => {
  const temp = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temp, 'crew-launch-test-'));
  const dataDir = path.join(directory, 'host-extension-data', 'big-feature-panel');
  const workspace = path.join(directory, 'project');
  const handlers = new Map();
  const thread = 'current-chat';
  const requestId = 'c9a982ae-82fb-463e-ad4d-fc41dc063927';
  const secondId = 'fab20f14-350c-45e9-b58f-8f8105f3c66c';
  const chatTitle = 'Discuss document previews';
  const recordPath = path.join(dataDir, 'crew-launches', requestId, 'launch.json');
  const request = { coordinatorThread: thread, workspace, requestId, plan: draft('bug') };
  let sends = 0;
  let helper;
  const stdout = (value) => ({ stdout: JSON.stringify(value) });

  try {
    await mkdir(workspace);
    await mkdir(dataDir, { recursive: true });
    await writeFile(path.join(dataDir, 'host-cli.json'), JSON.stringify({ executable: 'fixture-host' }));
    activate({ dataDir, extensionDir, handle: (name, handler) => handlers.set(name, handler) }, async (executable, args) => {
      assert.equal(executable, 'fixture-host');
      if (args[0] === 'harness') {
        if (args[1] === 'list') return stdout({ harnesses: ['codex'] });
        return stdout({ status: 'ready', defaultModel: selection.model,
          models: [{ id: selection.model, thinking: ['high'] }] });
      }
      if (args[1] === 'read') {
        return stdout({ threadId: args[2], cwd: args[2] === 'another-project' ? directory : workspace,
          title: chatTitle, status: 'running' });
      }
      const file = args[4];
      assert.deepEqual(args, ['thread', 'send', thread, '--message-file', file, '--mailbox', 'true', '--format', 'json']);
      sends += 1;
      const record = JSON.parse(await readFile(recordPath, 'utf8'));
      assert.equal(record.coordinatorThread, thread);
      assert.equal(record.thread, undefined);
      const prompt = await readFile(file, 'utf8');
      assert.match(prompt, /Use its earlier discussion to recover the task scope/);
      assert.match(prompt, /wait for my confirmation in this thread/);
      const claim = prompt.split('\n').find((line) => line.includes(' claim --launch '));
      [, helper] = [...claim.matchAll(/'([^']+)'/g)].map((match) => match[1]);
      if (scenario === 'unconfirmed delivery') throw new Error('The Host accepted the message, but the receipt was lost.');
      if (scenario === 'mailbox full' && sends === 1) {
        throw Object.assign(new Error('The Host rejected the message.'), {
          stderr: JSON.stringify({ error: { code: 'MAILBOX_FULL' } }),
        });
      }
      return stdout({ delivery: 'mailbox', threadId: thread });
    });
    const launch = launchAndWait(handlers);
    const claimAs = (id) => execute(process.execPath, [helper, 'claim', '--data-dir', dataDir, '--launch', requestId], {
      cwd: workspace, windowsHide: true, env: { ...process.env, CODEXHOST_THREAD_ID: id },
    });
    await assert.rejects(launch({ ...request, requestId: '40b31f55-cb81-4a22-9d92-4c27a7959636', coordinatorThread: 'another-project' }), /different project/);
    const expected = { thread, name: chatTitle };
    const expectedSends = scenario === 'mailbox full' ? 2 : 1;
    if (scenario === 'unconfirmed delivery') {
      await assert.rejects(launch(request), /did not confirm delivery/);
      await assert.rejects(launch(request), /delivery is pending or unconfirmed/);
    } else {
      if (scenario === 'mailbox full') await assert.rejects(launch(request), /mailbox is full/);
      assert.deepEqual(await Promise.all([launch(request), launch(request)]), [expected, expected]);
    }
    await assert.rejects(launch({ ...request, requestId: secondId }), /already pending in this chat/);
    assert.equal(sends, expectedSends);
    await assert.rejects(claimAs('wrong-chat'), /belongs to another thread/);
    const claimed = JSON.parse((await claimAs(thread)).stdout);
    assert.equal(claimed.existingCoordinator, true);
    assert.equal(claimed.title, chatTitle);
    assert.deepEqual(await launch(request), expected);
    assert.deepEqual(await launch(request), expected);
    await assert.rejects(launch({ ...request, requestId: secondId }), /already has a Crew run/);
    assert.equal(sends, expectedSends);
  } finally {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), temp);
    assert.match(path.basename(target), /^crew-launch-test-/);
    await rm(target, { recursive: true, force: true });
  }
});
