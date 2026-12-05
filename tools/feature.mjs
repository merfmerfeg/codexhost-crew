import { randomUUID } from 'node:crypto';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { crewRoleTaskNames, crewSnapshot, crewSubfeatures } from '../crew-model.mjs';
import { refineCrewTitle, startsCrewDevelopment } from '../crew-titles.mjs';
import { checkedChoices, crewLaunchDirectory, extensionId, featureFiles, progressSnapshot, readJson, selectedChoices, threadId, writeJson } from '../state.mjs';

function claimedCrew(feature) {
  return { prepared: true, started: Boolean(feature.journal), ...feature, roleTaskNames: crewRoleTaskNames(feature.crew) };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    thread: { type: 'string' }, name: { type: 'string' }, title: { type: 'string' },
    workspace: { type: 'string' }, journal: { type: 'string' }, 'roles-json': { type: 'string' },
    'data-json': { type: 'string' }, 'data-file': { type: 'string' }, 'data-dir': { type: 'string' }, launch: { type: 'string' },
  } });
  const [command] = positionals;
  if (positionals.length !== 1 || !['prepare', 'claim', 'read', 'bind', 'split', 'progress'].includes(command)) {
    throw new Error('Usage: feature.mjs prepare | claim --launch <id> | read | bind --journal <status.md> | split/progress --data-json <JSON>');
  }
  const hostDir = process.env.CODEXHOST_DATA_DIR || path.join(os.homedir(), '.codexhost');
  const dataDir = values['data-dir'] ?? path.join(hostDir, 'host-extension-data', extensionId);
  const thread = values.thread ?? process.env.CODEX_THREAD_ID;
  const files = featureFiles(dataDir, thread);
  const before = await readJson(files.feature);
  const roleOverrides = values['roles-json'] ? checkedChoices(JSON.parse(values['roles-json'])) : null;

  if (command === 'claim') {
    const directory = crewLaunchDirectory(dataDir, values.launch);
    const record = await readJson(path.join(directory, 'launch.json'));
    if (!record?.plan) throw new Error('Crew launch not found.');
    if (record.thread && featureFiles(dataDir, record.thread).feature !== files.feature) {
      throw new Error('This Crew run belongs to another thread.');
    }
    const workspace = await realpath(values.workspace ?? process.cwd());
    if (workspace !== record.workspace) throw new Error('Open the Crew thread in its original project directory.');
    if (before && before.runId !== values.launch) throw new Error('This thread already has a different Crew run.');
    const feature = before ?? {
      runId: values.launch, name: record.plan.slug, title: record.plan.name, workspace,
      crew: record.plan, createdAt: new Date().toISOString(), attachments: record.attachments,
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
  if (command === 'read' && before.crew) return claimedCrew(before);
  if (command === 'progress' || command === 'split') {
    if (!before.journal) throw new Error('Bind status.md before recording progress.');
    if (Boolean(values['data-json']) === Boolean(values['data-file'])) throw new Error('Specify either --data-json or --data-file.');
    const input = JSON.parse((values['data-json'] ?? await readFile(values['data-file'], 'utf8')).replace(/^\uFEFF/, ''));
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
    const snapshot = before.crew ? crewSnapshot(before.crew, input, previous) : progressSnapshot(input, previous);
    await writeJson(file, snapshot);
    if (before.crew && startsCrewDevelopment(before.crew, snapshot, previous)) {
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
