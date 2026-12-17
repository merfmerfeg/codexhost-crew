import { randomUUID } from 'node:crypto';
import { link, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crewIterationLimit, crewRoles, crewRoleTaskNames, crewSnapshot, crewSteps } from './crew-model.mjs';
import { readJson, threadId, writeJson } from './state.mjs';

function directory(feature) {
  if (!feature.crew?.subfeatureCoordinators || !feature.journal) throw new Error('Bind a split Crew run first.');
  return path.join(path.dirname(feature.journal), 'crew-state', feature.runId);
}

function partDir(feature, index) {
  if (!Number.isInteger(index) || index < 1 || index > feature.crew.subfeatures.length) throw new Error('Choose an approved subfeature number.');
  return path.join(directory(feature), String(index));
}

// Publish a complete immutable file even if two helper processes retry the same handoff.
async function recordOnce(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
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

export async function subfeatureState(feature) {
  const root = directory(feature);
  const names = feature.crew.subfeatures;
  const schedule = feature.crew.parallel ? await readJson(path.join(root, 'schedule.json'))
    : { waves: names.map((_, i) => [i + 1]) };
  const parts = await Promise.all(names.map(async (name, i) => {
    const dir = partDir(feature, i + 1);
    const [owner, progress] = await Promise.all(['coordinator', 'progress'].map(key => readJson(path.join(dir, key + '.json'))));
    return { index: i + 1, name, thread: owner?.thread ?? null, progress };
  }));
  return { schedule, parts };
}

function containsDirectory(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function approveWaves(feature, input) {
  const count = feature.crew.subfeatures.length;
  if (!feature.crew.parallel || !count) throw new Error('Confirm a parallel split before recording the architect decision.');
  const { waves, reason, report } = input;
  if (!Array.isArray(waves) || !waves.length || waves.some(wave => !Array.isArray(wave) || !wave.length)
    || waves.flat().length !== count || new Set(waves.flat()).size !== count
    || waves.flat().some(n => !Number.isInteger(n) || n < 1 || n > count)) {
    throw new Error('Schedule each approved subfeature exactly once in ordered waves.');
  }
  const architect = threadId(input.architect);
  if (typeof reason !== 'string' || !reason.trim() || typeof report !== 'string' || !report.trim()) {
    throw new Error('Include the main architect’s overlap and dependency decision and report path.');
  }
  const workspaces = {};
  for (const wave of waves.filter(group => group.length > 1)) {
    const locations = [];
    for (const index of wave) {
      const requested = input.workspaces?.[index];
      if (typeof requested !== 'string' || !path.isAbsolute(requested)) throw new Error('Provide a separate absolute workspace for each concurrent subfeature.');
      const workspace = await realpath(requested);
      if (!(await stat(workspace)).isDirectory()) throw new Error('Choose a workspace directory.');
      if (locations.some(other => containsDirectory(other, workspace) || containsDirectory(workspace, other))) {
        throw new Error('Concurrent subfeatures need separate, non-overlapping workspaces.');
      }
      locations.push(workspace);
      workspaces[index] = workspace;
    }
  }
  const schedule = { waves, workspaces, architect, reason: reason.trim(), report: report.trim() };
  const recorded = await recordOnce(path.join(directory(feature), 'schedule.json'), schedule);
  if (JSON.stringify(recorded) !== JSON.stringify(schedule)) throw new Error('A different schedule has already been recorded.');
  return recorded;
}

export function rootProgress(feature, input, state) {
  const steps = crewSteps(feature.crew);
  if (steps.some(step => step.subfeature && step.key === input.step)) throw new Error('Use the subfeature coordinator to report this stage.');
  if (input.step === 'subfeatures' && steps.some(step => step.group === 'before' && !input.completed?.includes(step.key))) {
    throw new Error('Finish the shared preparation stages before dispatching subfeatures.');
  }
  if ((input.kind === 'done' || steps.some(step => step.group === 'after' && step.key === input.step))
    && (!state.parts.length || state.parts.some(part => part.progress?.kind !== 'done'))) {
    throw new Error('Wait for all subfeature coordinators to finish.');
  }
  if (!Array.isArray(input.completed)) throw new Error('Provide completed step keys.');
  const owned = new Set(steps.filter(step => step.subfeature).map(step => step.key));
  return { ...input, completed: [...input.completed.filter(key => !owned.has(key)), ...state.parts.flatMap(part => part.progress?.completed ?? [])] };
}

export async function preparePart(feature, index, requestedWorkspace, brief) {
  const dir = partDir(feature, index);
  const parent = await readJson(path.join(path.dirname(feature.journal), 'status.json'));
  if (parent?.kind !== 'running' || parent.step !== 'subfeatures') throw new Error('Start the shared subfeatures phase first.');
  const { schedule, parts } = await subfeatureState(feature);
  if (!schedule) throw new Error('The main architect must approve a schedule before dispatch.');
  const wave = schedule.waves.findIndex(group => group.includes(index));
  if (wave < 0 || schedule.waves.slice(0, wave).flat().some(n => parts[n - 1].progress?.kind !== 'done')) {
    throw new Error('Earlier subfeatures in the schedule must finish first.');
  }
  if (typeof brief !== 'string' || !brief.trim()) throw new Error('Provide the subfeature scope, integration boundaries and report paths.');
  const approved = schedule.workspaces?.[index];
  const workspace = await realpath(requestedWorkspace ?? approved ?? feature.workspace);
  if (!(await stat(workspace)).isDirectory() || (approved && path.relative(approved, workspace) !== '')) {
    throw new Error('Use the workspace assigned to this subfeature.');
  }
  const request = await recordOnce(path.join(dir, 'assignment.json'), { workspace, brief, requestId: randomUUID() });
  if (request.workspace !== workspace || request.brief !== brief) throw new Error('Resume the existing subfeature assignment with its original workspace and brief.');
  return { ...request, thread: parts[index - 1].thread };
}

export async function registerPart(feature, index, caller, requestId) {
  const dir = partDir(feature, index);
  const request = await readJson(path.join(dir, 'assignment.json'));
  if (!request) throw new Error('The main coordinator must dispatch this subfeature first.');
  const thread = threadId(caller);
  const ownerFile = path.join(dir, 'coordinator.json');
  let owner = await readJson(ownerFile);
  if (!owner) {
    if (request.requestId !== requestId) throw new Error('Use the assignment from the subfeature launch message.');
    owner = await recordOnce(ownerFile, { thread });
  }
  if (owner.thread !== thread) throw new Error('This subfeature belongs to a different coordinator.');
  return request;
}

export async function partContext(feature, index, caller, requestId) {
  const request = await registerPart(feature, index, caller, requestId);
  const stages = crewSteps(feature.crew).filter(s => s.subfeature === index);
  return { name: feature.crew.subfeatures[index - 1], ...request, stages, roles: feature.crew.roles ?? crewRoles,
    maxIterations: crewIterationLimit(feature.crew.maxIterations),
    team: feature.crew.team, roleTaskNames: crewRoleTaskNames(feature.crew), journal: feature.journal,
    progress: await readJson(path.join(partDir(feature, index), 'progress.json')) };
}

export async function reportPart(feature, index, caller, input) {
  const ctx = await partContext(feature, index, caller);
  const keys = ctx.stages.map(s => s.key);
  if (!Array.isArray(input.completed) || input.completed.some(key => !keys.includes(key))
    || (['running', 'waiting'].includes(input.kind) && !keys.includes(input.step))
    || (input.rework && !keys.includes(input.rework.from))) throw new Error('Use only this subfeature’s stage keys.');
  if (input.kind === 'done' && (!keys.every(key => input.completed.includes(key)) || !input.summary?.trim())) {
    throw new Error('Complete all assigned stages and include a handoff summary before finishing.');
  }
  const next = crewSnapshot(feature.crew, input, ctx.progress);
  if (ctx.progress?.kind === 'done') {
    if (next.kind === 'done' && ctx.progress.summary === next.summary) return ctx.progress;
    throw new Error('This subfeature is already complete.');
  }
  const parent = await readJson(path.join(path.dirname(feature.journal), 'status.json'));
  if (!parent || ['done', 'stopped'].includes(parent.kind)) throw new Error('This Crew run is closed.');
  await writeJson(path.join(partDir(feature, index), 'progress.json'), next);
  return next;
}
