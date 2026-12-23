import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { checkedCrewPlan, crewAttachmentBytes, crewAttachmentChunk, crewAttachmentLimit, crewFallbackName, crewSlug, crewSnapshot, crewTitlePrefix } from './crew-model.mjs';
import { checkedCrewLibrary, crewConfiguration, crewPresetNameKey, currentCrewLibrary } from './crew-library.mjs';
import { subfeatureState } from './crew-subfeatures.mjs';
import { refineCrewTitle } from './crew-titles.mjs';
import { checkedChoices, crewLaunchDirectory, featureFiles, readProgress, readJson, roles, selectedChoices, stages, threadId, writeJson } from './state.mjs';

const run = promisify(execFile);
const launchStatusLifetime = 10 * 60_000;
const coordinatorSources = [
  'crew-model.mjs', 'crew-host.mjs', 'crew-titles.mjs', 'crew-compact.mjs', 'crew-cli.mjs', 'crew-executors.mjs', 'crew-subfeatures.mjs',
  'crew-icons.mjs', 'crew-messages.mjs', 'state.mjs', 'tools/feature.mjs', 'skill/crew/subfeatures.md',
  'skill/crew/SKILL.md', 'skill/crew/host-panel.md', 'skill/crew/stages.md',
];

function hostFailure(error) {
  for (const output of [error.stdout, error.stderr]) {
    try {
      const failure = JSON.parse(output)?.error;
      if (typeof failure?.code === 'string') return failure;
    } catch { /* The CLI may have exited before writing JSON. */ }
  }
  return error;
}

async function isFile(file) {
  return file && (await stat(file).catch(() => null))?.isFile();
}

async function hostExecutable(config) {
  if (config?.executable && (!path.isAbsolute(config.executable) || await isFile(config.executable))) return config.executable;
  const name = process.platform === 'win32' ? 'codexhost.exe' : 'codexhost';
  const candidates = [
    process.env.CODEXHOST_CLI_PATH,
    path.resolve(path.dirname(process.execPath), '..', 'bin', name),
  ];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'codexhost', 'bin', name));
  }
  for (const candidate of candidates) if (await isFile(candidate)) return candidate;
  return name;
}

function shellArg(value) {
  const separator = process.platform === 'win32' ? "''" : "'\"'\"'";
  return "'" + value.replaceAll("'", separator) + "'";
}

export function activate(ctx, execute = run) {
  const calls = new Map();
  const launching = new Map();
  const uploads = new Map();
  let coordinator;
  let saveQueue = Promise.resolve();
  let libraryQueue = Promise.resolve();
  const libraryPath = path.join(ctx.dataDir, 'crew-library.json');
  const crewLibrary = async () => currentCrewLibrary(await readJson(libraryPath));

  function changeLibrary(update) {
    const result = libraryQueue.then(async () => {
      const current = await crewLibrary();
      const proposed = update(current);
      if (proposed === current) return current;
      const library = { revision: current.revision + 1, promptVersion: current.promptVersion, ...checkedCrewLibrary(proposed) };
      await writeJson(libraryPath, library);
      return library;
    });
    libraryQueue = result.catch(() => {});
    return result;
  }

  ctx.handle('crewLibrary', crewLibrary);
  ctx.handle('saveCrewLibrary', (input) => changeLibrary((current) => {
    if (input?.revision !== current.revision) throw new Error('The Crew library changed in another window. Reopen the launcher to load it.');
    return input;
  }));
  ctx.handle('saveCrewPreset', async ({ revision, entry }) => {
    let presetId;
    const library = await changeLibrary((current) => {
      if (revision !== current.revision) throw new Error('The Crew library changed in another window. Reopen the launcher to load it.');
      const key = crewPresetNameKey(entry?.label);
      if (!key) throw new Error('Enter a preset name.');
      const first = current.presets.find((preset) => crewPresetNameKey(preset.label) === key);
      presetId = first?.id ?? entry.id;
      const replacement = { ...entry, id: presetId };
      const presets = first
        ? current.presets.flatMap((preset) => preset === first ? [replacement] : crewPresetNameKey(preset.label) === key ? [] : [preset])
        : [...current.presets, replacement];
      return { ...current, presets };
    });
    return { library, presetId };
  });
  ctx.handle('migrateCrewPresets', ({ presets }) => changeLibrary((current) => {
    const migrated = [...current.presets];
    for (const entry of Array.isArray(presets) ? presets : []) {
      const label = typeof entry?.label === 'string' ? entry.label.trim().slice(0, 80) : '';
      if (!label) continue;
      const id = 'saved-' + createHash('sha256').update(JSON.stringify(entry)).digest('hex').slice(0, 32);
      if (!migrated.some((preset) => preset.id === id || crewPresetNameKey(preset.label) === crewPresetNameKey(label))) {
        migrated.push({ id, label, ...crewConfiguration(entry, current) });
      }
    }
    return migrated.length === current.presets.length ? current : { ...current, presets: migrated };
  }));

  function coordinatorFiles() {
    coordinator ??= (async () => {
      const source = ctx.extensionDir ?? fileURLToPath(new URL('.', import.meta.url));
      const contents = await Promise.all(coordinatorSources.map((file) => readFile(path.join(source, file))));
      const hash = createHash('sha256');
      for (const [index, file] of coordinatorSources.entries()) hash.update(JSON.stringify([file, contents[index].length])).update(contents[index]);
      const directory = path.join(ctx.dataDir, 'coordinator', hash.digest('hex').slice(0, 24));
      for (const [index, file] of coordinatorSources.entries()) {
        const dest = path.join(directory, file);
        const prior = await readFile(dest).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        if (prior?.equals(contents[index])) continue;
        await mkdir(path.dirname(dest), { recursive: true });
        await writeFile(dest, contents[index], { mode: 0o600 });
      }
      return {
        skill: path.join(directory, 'skill', 'crew', 'SKILL.md'),
        command: (process.platform === 'win32' ? '& ' : '') + [process.execPath, path.join(directory, 'tools', 'feature.mjs'),
          '--data-dir', ctx.dataDir].map(shellArg).join(' '),
      };
    })().catch((error) => { coordinator = null; throw error; });
    return coordinator;
  }

  async function host(args, workspace, launch = false) {
    const config = await readJson(path.join(ctx.dataDir, 'host-cli.json'));
    const executable = await hostExecutable(config);
    const env = { ...process.env, CODEXHOST_DATA_DIR: path.resolve(ctx.dataDir, '..', '..') };
    if (config?.node) env.CODEXHOST_CLI_NODE_PATH = config.node;
    if (launch) {
      delete env.CODEX_THREAD_ID;
      delete env.CODEXHOST_THREAD_ID;
    }
    try {
      const { stdout } = await execute(executable, args, {
        cwd: workspace, env, windowsHide: true, timeout: launch ? 45000 : 8000, maxBuffer: 1024 * 1024,
      });
      return JSON.parse(stdout);
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('CodexHost CLI could not be found. Open Crew from a local CodexHost installation.', { cause: error });
      if (args[0] === 'thread') {
        const cause = hostFailure(error);
        if (args[1] === 'read') throw new Error('CodexHost could not read this coordinator chat.', { cause });
        if (cause.code === 'MAILBOX_FULL') throw new Error('The chat mailbox is full. Retry after the queued messages run.', { cause });
        throw new Error('Host did not confirm delivery. Check the coordinator chat.', { cause });
      }
      throw new Error(launch ? 'Host did not confirm the new thread. Retry from this window.'
        : 'CodexHost could not load the catalog. Refresh the list to retry.');
    }
  }

  function cached(key, get) {
    const entry = calls.get(key);
    if (entry && entry.until > Date.now()) return entry.result;
    const result = get().catch((error) => {
      if (calls.get(key)?.result === result) calls.delete(key);
      throw error;
    });
    calls.set(key, { until: Date.now() + 45000, result });
    if (calls.size > 80) calls.delete(calls.keys().next().value);
    return result;
  }

  async function ready(params) {
    const files = featureFiles(ctx.dataDir, params?.thread);
    const feature = await readJson(files.feature);
    if (!feature || feature.runId !== params.runId) throw new Error('The Crew run in this thread has changed.');
    return { files, feature };
  }

  function catalog(workspace) {
    return cached(workspace, async () => {
      const data = await host(['harness', 'list', '--format', 'compact'], workspace);
      return data.harnesses ?? [];
    });
  }

  function models(workspace, harness) {
    return cached(JSON.stringify([workspace, harness]), async () => {
      if (!(await catalog(workspace)).includes(harness)) throw new Error('This harness is unavailable.');
      const data = await host(['harness', 'inspect', harness, '--cwd', workspace, '--refresh', 'false', '--format', 'compact'], workspace);
      return {
        ready: data.status === 'ready',
        defaultModel: data.defaultModel ?? '',
        defaultThinking: data.defaultThinkingOptionId ?? '',
        models: (data.models ?? []).map(({ id, label, thinking, provider, providerId }) => ({
          id, label: label ?? id, thinking: thinking ?? [], local: /\bollama\b/i.test([harness, provider, providerId, id].join(' ')),
        })),
      };
    });
  }

  async function project(value) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Open a local project to launch a crew.');
    const workspace = await realpath(value);
    if (!(await stat(workspace)).isDirectory()) throw new Error('The project directory is unavailable.');
    return workspace;
  }

  ctx.handle('crewProviders', async ({ workspace }) => catalog(await project(workspace)));
  ctx.handle('crewModels', async ({ workspace, harness }) => models(await project(workspace), harness));

  async function threadModelChoice(workspace, id, snapshot) {
    let harness = typeof snapshot?.harnessId === 'string' ? snapshot.harnessId.trim() : '';
    let model = typeof snapshot?.model === 'string' ? snapshot.model.trim() : '';
    let thinking = typeof snapshot?.thinking === 'string' ? snapshot.thinking.trim() : '';
    if (!harness || !model) {
      let cursor = null;
      for (let pageIndex = 0; pageIndex < 5; pageIndex++) {
        const args = ['thread', 'list', '--limit', '100', '--sort', 'updated-desc', '--format', 'json'];
        if (cursor) args.push('--cursor', cursor);
        const page = await host(args, workspace).catch(() => null);
        const rows = Array.isArray(page?.threads) ? page.threads : [];
        const match = rows.find((entry) => entry?.threadId && threadId(entry.threadId) === id);
        if (match) {
          harness = harness || (typeof match.harnessId === 'string' ? match.harnessId.trim() : '');
          model = model || (typeof match.model === 'string' ? match.model.trim() : '');
          thinking = thinking || (typeof match.thinking === 'string' ? match.thinking.trim() : '');
          break;
        }
        cursor = page?.nextCursor ?? null;
        if (!cursor) break;
      }
    }
    if (!harness) return null;
    if (!model) {
      const available = await models(workspace, harness).catch(() => null);
      const fallback = available?.models.find((entry) => entry.id === available.defaultModel) ?? available?.models[0];
      if (!fallback) return { harness, model: '', thinking: '' };
      model = fallback.id;
      if (!thinking) {
        thinking = fallback.thinking.includes(available.defaultThinking) ? available.defaultThinking : fallback.thinking[0] ?? '';
      }
    }
    return { harness, model, thinking };
  }

  ctx.handle('crewThreadModel', async ({ workspace, thread }) => {
    const dir = await project(workspace);
    const id = threadId(thread);
    const current = await host(['thread', 'read', id, '--format', 'json'], dir).catch(() => null);
    return threadModelChoice(dir, id, current);
  });

  function attachmentBytes(data, limit) {
    if (typeof data !== 'string' || data.length > Math.ceil(limit / 3) * 4 || !/^[A-Za-z\d+/]*={0,2}$/.test(data)) {
      throw new Error('An attachment could not be read.');
    }
    return Buffer.from(data, 'base64');
  }

  ctx.handle('crewAttachmentChunk', ({ requestId, index, offset, size, data }) => {
    crewLaunchDirectory(ctx.dataDir, requestId);
    const id = requestId.toLowerCase();
    if (!Number.isInteger(index) || index < 0 || index >= crewAttachmentLimit
      || !Number.isInteger(size) || size <= 0 || size > crewAttachmentBytes
      || !Number.isInteger(offset) || offset < 0 || offset >= size || offset % crewAttachmentChunk !== 0) {
      throw new Error('An attachment could not be read.');
    }
    const bytes = attachmentBytes(data, crewAttachmentChunk);
    if (bytes.length !== Math.min(crewAttachmentChunk, size - offset)) throw new Error('An attachment chunk is incomplete.');

    const now = Date.now();
    for (const [key, upload] of uploads) if (upload.expires <= now) uploads.delete(key);
    let upload = uploads.get(id);
    if (!upload) {
      if (uploads.size >= 4) throw new Error('Too many pending Crew uploads. Try again later.');
      upload = { files: new Map(), size: 0, expires: now };
      uploads.set(id, upload);
    }
    let file = upload.files.get(index);
    if (!file) {
      if (upload.size + size > crewAttachmentBytes) throw new Error('Attachments must total 32 MB or less.');
      file = { size, parts: [], received: 0 };
      upload.files.set(index, file);
      upload.size += size;
    }
    const part = offset / crewAttachmentChunk;
    const previous = file.parts[part];
    if (file.size !== size || (previous && !previous.equals(bytes))) throw new Error('An attachment changed during upload.');
    if (!previous) {
      file.parts[part] = bytes;
      file.received += bytes.length;
    }
    upload.expires = now + 5 * 60_000;
    return { received: true };
  });

  function readAttachments(input, upload) {
    if (!Array.isArray(input) || input.length > crewAttachmentLimit) throw new Error('Attach up to 12 files.');
    let size = 0;
    return input.map(({ name, data, size: fileSize }, index) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('An attachment could not be read.');
      const stored = upload?.files.get(index);
      if (data === undefined && (!stored || stored.size !== fileSize || stored.received !== fileSize)) {
        throw new Error('An attachment did not finish uploading. Retry from this window.');
      }
      const bytes = data === undefined ? Buffer.concat(stored.parts, fileSize) : attachmentBytes(data, 192 * 1024);
      size += bytes.length;
      if (size > crewAttachmentBytes) throw new Error('Attachments must total 32 MB or less.');
      return { name: path.basename(name).replace(/[\r\n\0]/g, ' ').slice(0, 180), bytes };
    });
  }

  async function sendCoordinatorLaunch(thread, workspace, requestId, file) {
    const { launch } = featureFiles(ctx.dataDir, thread);
    await mkdir(path.dirname(launch), { recursive: true });
    try {
      await writeFile(launch, requestId, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (await readFile(launch, 'utf8') === requestId) {
        throw new Error('Crew delivery is pending or unconfirmed. Check the coordinator chat.');
      }
      throw new Error('A Crew launch is already pending in this chat. Open New crew to start a separate run.');
    }
    try {
      const result = await host(['thread', 'send', thread, '--message-file', file, '--mailbox', 'true', '--format', 'json'], workspace, true);
      if (!['started', 'mailbox'].includes(result.delivery)) {
        throw new Error('Host did not confirm delivery. Check the coordinator chat.');
      }
    } catch (error) {
      // An interrupted CLI call can leave an accepted message in the Host's mailbox.
      if (error.cause?.details?.notStarted || ['ENOENT', 'THREAD_NOT_FOUND', 'THREAD_BUSY', 'MAILBOX_FULL', 'INVALID_ARGUMENT'].includes(error.cause?.code)) {
        await rm(launch, { force: true });
      }
      throw error;
    }
    return thread;
  }

  async function launchCrew({ directory, requestId, workspace, coordinatorThread, plan, draft, libraryRevision, attachments, digest, useAutomaticName }) {
    const recordPath = path.join(directory, 'launch.json');
    const prior = await readJson(recordPath);
    if (prior?.digest !== undefined && prior.digest !== digest) throw new Error('Start a new launch after editing the plan.');
    if (prior?.thread) return { thread: prior.thread, name: prior.plan.name };
    let current;
    if (coordinatorThread) {
      const existing = await readJson(featureFiles(ctx.dataDir, coordinatorThread).feature);
      if (existing?.runId === requestId && prior) {
        await writeJson(recordPath, { ...prior, thread: coordinatorThread });
        return { thread: coordinatorThread, name: prior.plan.name };
      }
      if (existing) throw new Error('This chat already has a Crew run. Open New crew to start a separate run.');
      current = await host(['thread', 'read', coordinatorThread, '--format', 'json'], workspace);
      if (threadId(current.threadId) !== coordinatorThread || await project(current.cwd) !== workspace) {
        throw new Error('The coordinator chat belongs to a different project.');
      }
    }
    const { skill, command } = await coordinatorFiles();
    let record = prior;
    if (!record) {
      if (libraryRevision !== undefined) {
        const library = await crewLibrary();
        if (library.revision !== libraryRevision) throw new Error('The Crew library changed. Reopen the launcher to load it.');
        plan = checkedCrewPlan(draft, library);
      }
      const usedRoles = new Set(plan.stages.map(({ role }) => role));
      if (plan.parallel) usedRoles.add('architect');
      for (const role of plan.roles ?? []) {
        if (role?.shared === true && plan.enabledRoles?.includes(role.id)) usedRoles.add(role.id);
      }
      usedRoles.delete('user');
      let coordinator = plan.coordinator ?? null;
      if (!coordinator && coordinatorThread && current?.harnessId) {
        const detected = await threadModelChoice(workspace, coordinatorThread, current);
        if (detected?.harness && detected.model) coordinator = detected;
        else if (detected?.harness) coordinator = { harness: detected.harness, model: '', thinking: '' };
      }
      const modelInfo = Object.fromEntries(await Promise.all([...usedRoles].map(async (role) => {
        const choice = plan.team[role];
        const available = await models(workspace, choice.harness).catch(() => null);
        const model = available?.models.find(({ id }) => id === choice.model);
        if (!available?.ready || !model || (choice.thinking && !model.thinking.includes(choice.thinking))) {
          throw new Error('The selected provider, model or reasoning level is unavailable for ' + role + '.');
        }
        return [role, { label: model.label, levels: model.thinking }];
      })));
      if (plan.coordinator) {
        const available = await models(workspace, plan.coordinator.harness).catch(() => null);
        const model = available?.models.find(({ id }) => id === plan.coordinator.model);
        if (!available?.ready || !model || (plan.coordinator.thinking && !model.thinking.includes(plan.coordinator.thinking))) {
          throw new Error('The selected provider, model or reasoning level is unavailable for coordinator.');
        }
        modelInfo._coordinator = { label: model.label, levels: model.thinking };
      } else if (coordinator?.harness && coordinator.model) {
        const available = await models(workspace, coordinator.harness).catch(() => null);
        const model = available?.models.find(({ id }) => id === coordinator.model);
        if (model) modelInfo._coordinator = { label: model.label, levels: model.thinking };
      }
      await mkdir(directory, { recursive: true });
      const files = [];
      for (const { name, bytes } of attachments) {
        const extension = path.extname(name).match(/^\.[a-z\d]{1,12}$/i)?.[0] ?? '';
        const file = path.join(directory, 'attachment-' + (files.length + 1) + extension);
        await writeFile(file, bytes, { mode: 0o600 });
        files.push({ name, file });
      }
      const fallback = crewFallbackName(plan.description);
      const name = useAutomaticName ? current?.title?.trim().slice(0, 100) || fallback : plan.name;
      record = { digest, workspace, plan: { ...plan, ...(coordinator ? { coordinator } : {}), name, slug: crewSlug(name), modelInfo }, attachments: files,
        ...(coordinatorThread ? { coordinatorThread } : {}) };
      await writeJson(recordPath, record);
    }
    const title = crewTitlePrefix + record.plan.name;
    const message = [
      'Crew launch from CodexHost. Read the coordinator instructions in ' + JSON.stringify(skill) + ' and follow their linked guides.',
      'Claim the saved plan with the command below. Reuse the same helper path and --data-dir argument for later commands.',
      '',
      '~~~',
      command + ' claim --launch ' + requestId,
      '~~~',
      'Present the selected plan and wait for my confirmation in this thread before starting work. Reply in the language of my task.',
      ...(coordinatorThread ? ['You are coordinating in the existing chat. Use its earlier discussion to recover the task scope, decisions, and constraints. Reply in the language of that discussion when no new task was provided.'] : []),
      ...(record.attachments.length ? ['List the attachments in the plan. To view images, use the local paths returned in attachments.'] : []),
      '',
      record.plan.description,
    ].join('\n');
    const requestFolder = await mkdtemp(path.join(os.tmpdir(), 'crew-launch-'));
    const file = path.join(requestFolder, 'task.md');
    try {
      await writeFile(file, message, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const coord = record.plan.coordinator;
      const coordHarness = coord?.harness || 'codex';
      const thread = coordinatorThread
        ? await sendCoordinatorLaunch(coordinatorThread, workspace, requestId, file)
        : threadId((await host([
          'delegate', 'start', '--harness', coordHarness, '--cwd', workspace,
          '--task-name', title, '--task-file', file,
          ...(coord?.model ? ['--model', coord.model] : []),
          ...(coord?.thinking ? ['--thinking', coord.thinking] : []),
          '--request-id', requestId, '--format', 'compact',
        ], workspace, true)).thread);
      await writeJson(recordPath, { ...record, thread });
      if (!coordinatorThread && useAutomaticName) {
        void refineCrewTitle(ctx.dataDir, thread, { runId: requestId, crew: record.plan, workspace }, undefined, { provisional: true });
      }
      return { thread, name: record.plan.name };
    } finally {
      await rm(file, { force: true }).catch(() => {});
      await rmdir(requestFolder).catch(() => {});
    }
  }

  ctx.handle('launch', async (params) => {
    const directory = crewLaunchDirectory(ctx.dataDir, params?.requestId);
    const requestId = params.requestId.toLowerCase();
    const { plan: draft, libraryRevision } = params;
    const coordinatorThread = params.coordinatorThread === undefined ? null : threadId(params.coordinatorThread);
    if (!draft || (libraryRevision !== undefined && (!Number.isSafeInteger(libraryRevision) || libraryRevision < 0))) {
      throw new Error('Provide a valid Crew plan.');
    }
    const plan = libraryRevision === undefined ? checkedCrewPlan(draft) : null;
    const useAutomaticName = typeof draft.name !== 'string' || !draft.name.trim();
    const workspace = await project(params.workspace);
    const upload = uploads.get(requestId);
    const attachments = readAttachments(params.attachments ?? [], upload);
    const launchInput = libraryRevision === undefined ? [workspace, plan] : [workspace, libraryRevision, draft];
    if (coordinatorThread) launchInput.push(coordinatorThread);
    const hash = createHash('sha256').update(JSON.stringify(launchInput));
    for (const { name, bytes } of attachments) hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    const digest = hash.digest('hex');
    for (const [id, job] of launching) if (job.expires <= Date.now()) launching.delete(id);
    const existing = launching.get(requestId);
    if (existing?.digest !== undefined && existing.digest !== digest) throw new Error('Start a new launch after editing the plan.');
    if (existing?.status === 'ready') return { status: 'ready', thread: existing.thread, name: existing.name };
    if (existing?.status === 'pending') return { status: 'pending' };
    if ([...launching.values()].filter(({ status }) => status === 'pending').length >= 8) {
      throw new Error('Too many Crew launches are in progress. Try again in a moment.');
    }
    const pending = { status: 'pending', digest };
    launching.set(requestId, pending);
    // Host kills the extension when an individual RPC exceeds its deadline.
    void launchCrew({ directory, requestId, workspace, coordinatorThread, plan, draft, libraryRevision, attachments, digest, useAutomaticName })
      .then(
        (receipt) => Object.assign(pending, { status: 'ready', ...receipt }),
        (error) => Object.assign(pending, { status: 'failed', message: String(error?.message ?? 'Could not launch Crew.') }),
      ).finally(() => {
        pending.expires = Date.now() + launchStatusLifetime;
        if (uploads.get(requestId) === upload) uploads.delete(requestId);
      });
    return { status: 'pending' };
  });

  ctx.handle('launchStatus', async ({ requestId }) => {
    const directory = crewLaunchDirectory(ctx.dataDir, requestId);
    const job = launching.get(requestId.toLowerCase());
    if (job?.expires <= Date.now()) launching.delete(requestId.toLowerCase());
    else if (job) {
      const { status, thread, name, message } = job;
      if (status === 'ready') return { status, thread, name };
      if (status === 'failed') return { status, message };
      return { status };
    }
    const record = await readJson(path.join(directory, 'launch.json'));
    return record?.thread ? { status: 'ready', thread: record.thread, name: record.plan.name } : { status: 'missing' };
  });

  ctx.handle('hasRun', async ({ thread }) => Boolean(await readJson(featureFiles(ctx.dataDir, thread).feature)));

  ctx.handle('panel', async ({ thread, crew }) => {
    const files = featureFiles(ctx.dataDir, thread);
    const feature = await readJson(files.feature);
    if (!feature) return null;
    if (feature.crew) {
      if (!crew) return null;
      const status = feature.journal ? await readJson(path.join(path.dirname(feature.journal), 'status.json')) : null;
      const titles = await Promise.all([files.title, files.launchTitle].map((file) => readJson(file).catch(() => null)));
      const title = titles.find((entry) => entry?.runId === feature.runId && entry.title)?.title ?? feature.title;
      return { runId: feature.runId, title, crew: feature.crew,
        ...(feature.crew.subfeatureCoordinators && feature.journal ? await subfeatureState(feature) : {}),
        progress: status?.version === 2 ? status : crewSnapshot(feature.crew,
          { kind: 'waiting', step: 'confirm', completed: [], waiting: 'Confirm the plan in chat.' }, null, feature.createdAt) };
    }
    const selection = await readJson(files.selection);
    const progress = feature.journal ? await readProgress(feature.journal) : { kind: 'setup', current: 0, completed: [] };
    return {
      runId: feature.runId, title: feature.title, name: feature.name, started: Boolean(feature.journal),
      roles, stages, progress, suggestions: feature.suggestions ?? null,
      choices: feature.journal ? (feature.accepted ?? null) : selectedChoices(feature, selection),
    };
  });

  ctx.handle('catalog', async (params) => {
    const { feature } = await ready(params);
    return catalog(feature.workspace);
  });

  ctx.handle('models', async (params) => {
    const { feature } = await ready(params);
    return models(feature.workspace, params.harness);
  });

  ctx.handle('save', (params) => {
    const pending = saveQueue.then(async () => {
      const { feature, files } = await ready(params);
      if (feature.journal) throw new Error('The crew has already started.');
      const choices = checkedChoices(params.choices);
      await Promise.all(roles.map(async ({ id, label }) => {
        const choice = choices[id];
        const available = await models(feature.workspace, choice.harness);
        const model = available.models.find((item) => item.id === choice.model);
        if (!available.ready || !model || (choice.thinking && !model.thinking.includes(choice.thinking))) {
          throw new Error('The selected model or reasoning level for ' + label + ' is unavailable in Host.');
        }
      }));
      const latest = await ready(params);
      if (latest.feature.journal) throw new Error('The crew has already started.');
      await writeJson(files.selection, { runId: feature.runId, choices });
      return { saved: true };
    });
    saveQueue = pending.catch(() => {});
    return pending;
  });
}
