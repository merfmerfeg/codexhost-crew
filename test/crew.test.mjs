import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { activate } from '../backend.mjs';
import { checkedCrewPlan, crewAttachmentChunk, crewFallbackName, crewPresets, crewSnapshot, crewStages, crewSteps } from '../crew-model.mjs';

const execute = promisify(execFile);
const extensionDir = fileURLToPath(new URL('..', import.meta.url));
const selection = { harness: 'codex', model: 'gpt-fixture', thinking: 'high' };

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

test('Crew schedules shared stages once and repeats selected per-subfeature stages in order', () => {
  const plan = checkedCrewPlan(draft('large', ['Drafts queue', 'Sync conflict resolution']));
  assert.deepEqual(crewSteps(plan).map(({ key }) => key), [
    'research', 'architecture', '1/development', '1/review', '1/testing',
    '2/development', '2/review', '2/testing', 'cleanup', 'acceptance',
  ]);
  const state = crewSnapshot(plan, {
    kind: 'running', step: '2/development', round: 2, completed: ['research', '1/testing', '2/development'],
    rework: { from: '2/review', reason: 'Resolve concurrent writes.' },
  }, null, '2026-12-01T09:00:00.000Z');
  assert.deepEqual(state.completed, ['research', '1/testing']);
  assert.equal(state.rework.from, '2/review');
  assert.equal(state.history.length, 1);
  assert.throws(() => checkedCrewPlan(draft('large', ['Same', 'same'])), /different name/);
});

test('Crew fallback drops greetings and task introductions and stays short', () => {
  assert.equal(crewFallbackName('Привет!\nНам с тобой надо исправить поиск по цвету. Добавь тест.'), 'Исправить поиск по цвету');
  assert.equal(crewFallbackName('Hey, could you please fix the login page? Update the docs.'), 'Fix the login page');
  assert.equal(crewFallbackName('Нужно добавить удобный доступ к настройкам аккаунта и профиля.'), 'Добавить удобный доступ к настройкам аккаунта');
});

test('launcher persists the Crew plan before submitting and the coordinator can claim and approve a deferred split', async () => {
  const temp = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(temp, 'crew-launch-test-'));
  const dataDir = path.join(directory, 'host-extension-data', 'big-feature-panel');
  const workspace = path.join(directory, 'project');
  const handlers = new Map();
  const requestId = 'c9a982ae-82fb-463e-ad4d-fc41dc063927';
  const fallbackId = 'fab20f14-350c-45e9-b58f-8f8105f3c66c';
  const codex = path.join(directory, 'fixture-codex.exe');
  const imageBytes = randomBytes(crewAttachmentChunk + 32);
  const titleRequests = [];
  const generatedName = 'Sync offline drafts and resolve conflicts';
  let failNaming = false;
  let launches = 0;
  let messageFile;
  let helper;
  const cli = async (...args) => {
    const { stdout } = await execute(process.execPath, [helper, '--data-dir', dataDir, ...args], {
      cwd: workspace, windowsHide: true, env: { ...process.env, CODEXHOST_DATA_DIR: workspace, CODEX_THREAD_ID: 'fixture-coordinator' },
    });
    return JSON.parse(stdout);
  };
  try {
    await mkdir(dataDir, { recursive: true });
    await mkdir(workspace);
    await writeFile(codex, '');
    await writeFile(path.join(dataDir, 'host-cli.json'), JSON.stringify({ executable: 'fixture-host', codex }));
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
        const record = JSON.parse(await readFile(path.join(dataDir, 'crew-launches', fallbackId, 'launch.json'), 'utf8'));
        assert.equal(record.plan.name, 'Исправить поиск файлов');
        return { stdout: '{"thread":"codex://threads/fixture-fallback"}' };
      }
      assert.deepEqual(args, [
        'delegate', 'start', '--harness', 'codex', '--cwd', workspace,
        '--task-name', 'Crew · ' + generatedName, '--task-file', messageFile, '--request-id', requestId, '--format', 'compact',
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
      assert.equal(claimed.crew.name, generatedName);
      assert.equal(claimed.crew.slug, 'sync-offline-drafts-and-resolve-conflicts');
      assert.deepEqual(claimed.crew.subfeatures, []);
      assert.equal(claimed.crew.team.researcher.model, 'gpt-fixture');
      assert.equal(await readFile(claimed.attachments[0].file, 'utf8'), 'reference');
      assert.equal(claimed.attachments[1].name, 'mockup.png');
      assert.deepEqual(await readFile(claimed.attachments[1].file), imageBytes);
      return { stdout: JSON.stringify({ thread: 'codex://threads/fixture-coordinator' }) };
    };
    activate({
      dataDir, extensionDir, handle: (name, handler) => handlers.set(name, handler),
    }, (executable, args, options) => {
      if (args[0] !== 'exec') return runHost(executable, args, options);
      assert.equal(executable, process.env.CODEXHOST_STOCK_CODEX_PATH || codex);
      assert.ok(args.includes('--ephemeral') && args.includes('read-only') && args.at(-1) === '-');
      assert.notEqual(options.cwd, workspace);
      assert.equal(options.timeout, 7_000);
      const stdin = new PassThrough();
      const execution = (async () => {
        const chunks = [];
        for await (const chunk of stdin) chunks.push(chunk);
        titleRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8').split('\n').at(-1)));
        if (failNaming) throw new Error('Fixture timed out');
        return { stdout: '«' + generatedName + '»\n' };
      })();
      return Object.assign(execution, { child: { stdin } });
    });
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
    const launch = handlers.get('launch');
    const request = { workspace, requestId, plan: draft('large'), attachments: [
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
    const result = await Promise.all([launch(request), launch(request)]);
    const created = { thread: 'fixture-coordinator', name: generatedName };
    assert.deepEqual(result, [created, created]);
    await chunk(0);
    await chunk(crewAttachmentChunk);
    assert.deepEqual(await launch(request), result[0]);
    assert.equal(launches, 1);
    assert.deepEqual(titleRequests, [{ description: 'Offline drafts sync\nStore drafts offline.', subfeatures: [] }]);
    await assert.rejects(readFile(messageFile), { code: 'ENOENT' });
    await chunk(0);
    await chunk(crewAttachmentChunk);
    await assert.rejects(launch({ ...request, plan: draft('bug') }), /editing the plan/);
    const panel = handlers.get('panel');
    const current = await panel({ thread: 'fixture-coordinator', crew: true });
    assert.equal(current.progress.step, 'confirm');
    const journal = path.join(workspace, 'status.md');
    await writeFile(journal, '# Crew run');
    await cli('bind', '--journal', journal);
    await cli('progress', '--data-json', JSON.stringify({ kind: 'waiting', step: 'split', completed: ['research'] }));
    await cli('split', '--data-json', JSON.stringify(['Drafts queue', 'Sync']));
    await cli('progress', '--data-json', JSON.stringify({ kind: 'running', step: '1/development', completed: ['research', 'architecture'] }));
    const started = await panel({ thread: 'fixture-coordinator', crew: true });
    assert.deepEqual(started.crew.subfeatures, ['Drafts queue', 'Sync']);
    assert.equal(started.progress.step, '1/development');
    assert.equal(started.progress.version, 2);
    failNaming = true;
    const fallbackPlan = {
      ...draft('large', ['Фильтры поиска', 'Обработка пустого результата']),
      description: 'Привет!\nНам с тобой надо исправить поиск файлов. Ещё нужно обработать пустой результат.',
    };
    const fallback = { workspace, requestId: fallbackId, plan: fallbackPlan };
    assert.deepEqual(await launch(fallback), { thread: 'fixture-fallback', name: 'Исправить поиск файлов' });
    assert.deepEqual(await launch(fallback), { thread: 'fixture-fallback', name: 'Исправить поиск файлов' });
    assert.deepEqual(titleRequests.at(-1), { description: fallbackPlan.description, subfeatures: fallbackPlan.subfeatures });
    assert.equal(titleRequests.length, 2);
  } finally {
    const target = await realpath(directory);
    assert.equal(path.dirname(target), temp);
    assert.match(path.basename(target), /^crew-launch-test-/);
    await rm(target, { recursive: true, force: true });
  }
});
