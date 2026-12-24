import { randomUUID } from 'node:crypto';
import { link, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { crewIterationLimit, crewPartSteps, crewRoles, crewRoleTaskNames, crewSnapshot, crewSteps, crewSubfeatures } from './crew-model.mjs';
import { readJson, threadId, writeJson } from './state.mjs';

export const maxSubfeatureDepth = 3;

export function parseSubfeaturePath(raw) {
  const value = typeof raw === 'number' && Number.isInteger(raw) ? String(raw)
    : typeof raw === 'string' ? raw.trim() : '';
  if (!/^[1-9]\d*(?:\.[1-9]\d*)*$/.test(value)) {
    throw new Error('Choose an approved subfeature number or nested path (for example 1 or 4.1).');
  }
  const segments = value.split('.').map(Number);
  if (segments.length > maxSubfeatureDepth) {
    throw new Error('Subfeature nesting is limited to ' + maxSubfeatureDepth + ' levels.');
  }
  if (segments.some((n) => !Number.isSafeInteger(n) || n < 1)) {
    throw new Error('Choose an approved subfeature number or nested path (for example 1 or 4.1).');
  }
  return { path: segments.join('.'), segments, index: segments.at(-1), depth: segments.length };
}

export function parentSubfeaturePath(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const { segments } = parseSubfeaturePath(raw);
  return segments.length > 1 ? segments.slice(0, -1).join('.') : null;
}

export function subfeatureScopeSegments(raw) {
  if (raw === null || raw === undefined || raw === '') return [];
  const { segments } = parseSubfeaturePath(raw);
  const parts = [String(segments[0])];
  for (let i = 1; i < segments.length; i++) parts.push('children', String(segments[i]));
  return parts;
}

function directory(feature) {
  if (!feature.crew?.subfeatureCoordinators || !feature.journal) throw new Error('Bind a split Crew run first.');
  return path.join(path.dirname(feature.journal), 'crew-state', feature.runId);
}

export function partDirectory(feature, partPath) {
  return path.join(directory(feature), ...subfeatureScopeSegments(partPath));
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

async function childNames(feature, parentPath) {
  if (!parentPath) return feature.crew.subfeatures ?? [];
  const saved = await readJson(path.join(partDirectory(feature, parentPath), 'subfeatures.json'));
  return Array.isArray(saved) ? saved : [];
}

async function readNodeSchedule(feature, parentPath, names) {
  const file = path.join(parentPath ? partDirectory(feature, parentPath) : directory(feature), 'schedule.json');
  const recorded = await readJson(file);
  if (recorded) return recorded;
  if (!parentPath && feature.crew.parallel) return null;
  return { waves: names.map((_, i) => [i + 1]) };
}

export async function resolvePart(feature, rawPath) {
  const parsed = parseSubfeaturePath(rawPath);
  let currentPath = null;
  let name = '';
  for (const segment of parsed.segments) {
    const names = await childNames(feature, currentPath);
    if (segment < 1 || segment > names.length) {
      throw new Error('Choose an approved subfeature number.');
    }
    name = names[segment - 1];
    currentPath = currentPath ? currentPath + '.' + segment : String(segment);
  }
  const parentPath = parentSubfeaturePath(parsed.path);
  const dir = partDirectory(feature, parsed.path);
  return { ...parsed, name, parentPath, dir };
}

export async function subfeatureState(feature, parentPath = null) {
  const names = await childNames(feature, parentPath);
  const schedule = await readNodeSchedule(feature, parentPath, names);
  const parts = await Promise.all(names.map(async (name, i) => {
    const index = i + 1;
    const partPath = parentPath ? parentPath + '.' + index : String(index);
    const dir = partDirectory(feature, partPath);
    const [owner, progress, nestedNames] = await Promise.all([
      readJson(path.join(dir, 'coordinator.json')),
      readJson(path.join(dir, 'progress.json')),
      readJson(path.join(dir, 'subfeatures.json')),
    ]);
    const subfeatures = Array.isArray(nestedNames) ? nestedNames : [];
    const nested = subfeatures.length ? await subfeatureState(feature, partPath) : null;
    return {
      index,
      path: partPath,
      name,
      thread: owner?.thread ?? null,
      progress,
      ...(subfeatures.length ? { subfeatures, schedule: nested.schedule, children: nested.parts } : {}),
    };
  }));
  return { schedule, parts };
}

export async function allSubfeatureCoordinatorThreads(feature) {
  const threads = new Set();
  if (!feature?.crew?.subfeatureCoordinators || !feature?.journal) return threads;
  function collect(parts) {
    for (const part of parts ?? []) {
      if (part?.thread) threads.add(part.thread);
      if (part?.children?.length) collect(part.children);
    }
  }
  const { parts } = await subfeatureState(feature);
  collect(parts);
  return threads;
}

function containsDirectory(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function splitPart(feature, rawPath, caller, names) {
  const part = await resolvePart(feature, rawPath);
  if (part.depth >= maxSubfeatureDepth) {
    throw new Error('Subfeature nesting is limited to ' + maxSubfeatureDepth + ' levels.');
  }
  const owner = await readJson(path.join(part.dir, 'coordinator.json'));
  if (!owner?.thread || owner.thread !== threadId(caller)) {
    throw new Error('Only this subfeature’s coordinator can split it.');
  }
  const progress = await readJson(path.join(part.dir, 'progress.json'));
  if (progress?.kind === 'done' || progress?.kind === 'stopped') {
    throw new Error('This subfeature is already closed.');
  }
  const existing = await readJson(path.join(part.dir, 'subfeatures.json'));
  const subfeatures = crewSubfeatures(names);
  if (!subfeatures.length) throw new Error('Specify the nested subfeatures.');
  if (existing) {
    if (JSON.stringify(existing) === JSON.stringify(subfeatures)) {
      return {
        updated: true,
        subfeature: part.path,
        subfeatures: existing,
        children: existing.map((name, i) => ({ path: part.path + '.' + (i + 1), name })),
      };
    }
    throw new Error('This subfeature has already been split.');
  }
  const recorded = await recordOnce(path.join(part.dir, 'subfeatures.json'), subfeatures);
  if (JSON.stringify(recorded) !== JSON.stringify(subfeatures)) {
    throw new Error('This subfeature has already been split.');
  }
  return {
    updated: true,
    subfeature: part.path,
    subfeatures: recorded,
    children: recorded.map((name, i) => ({ path: part.path + '.' + (i + 1), name })),
  };
}

export async function approveWaves(feature, input, rawParentPath = null, caller = null) {
  const parentPath = rawParentPath ? (await resolvePart(feature, rawParentPath)).path : null;
  if (parentPath) {
    const owner = await readJson(path.join(partDirectory(feature, parentPath), 'coordinator.json'));
    if (!owner?.thread || owner.thread !== threadId(caller)) {
      throw new Error('Only this subfeature’s coordinator can schedule its nested subfeatures.');
    }
  }
  const names = await childNames(feature, parentPath);
  const count = names.length;
  if ((!parentPath && !feature.crew.parallel) || !count) {
    throw new Error(parentPath
      ? 'Split this subfeature into nested items before scheduling waves.'
      : 'Confirm a parallel split before recording the architect decision.');
  }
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
  const target = path.join(parentPath ? partDirectory(feature, parentPath) : directory(feature), 'schedule.json');
  const recorded = await recordOnce(target, schedule);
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

export async function preparePart(feature, rawPath, requestedWorkspace, brief, caller = null) {
  const part = await resolvePart(feature, rawPath);
  let parentWorkspace = feature.workspace;
  let parentThread = null;
  if (!part.parentPath) {
    const parent = await readJson(path.join(path.dirname(feature.journal), 'status.json'));
    if (parent?.kind !== 'running' || parent.step !== 'subfeatures') throw new Error('Start the shared subfeatures phase first.');
  } else {
    const parentDir = partDirectory(feature, part.parentPath);
    const parentOwner = await readJson(path.join(parentDir, 'coordinator.json'));
    if (!parentOwner?.thread || parentOwner.thread !== threadId(caller)) {
      throw new Error('Only the parent subfeature coordinator can dispatch its nested subfeatures.');
    }
    parentThread = parentOwner.thread;
    const parentProgress = await readJson(path.join(parentDir, 'progress.json'));
    if (parentProgress?.kind !== 'running' || parentProgress.step !== 'subfeatures') {
      throw new Error('Record step "subfeatures" on the parent subfeature before dispatching nested items.');
    }
    const parentAssignment = await readJson(path.join(parentDir, 'assignment.json'));
    if (parentAssignment?.workspace) parentWorkspace = parentAssignment.workspace;
  }
  const { schedule, parts } = await subfeatureState(feature, part.parentPath);
  if (!schedule) throw new Error('The main architect must approve a schedule before dispatch.');
  const wave = schedule.waves.findIndex(group => group.includes(part.index));
  if (wave < 0 || schedule.waves.slice(0, wave).flat().some(n => parts[n - 1].progress?.kind !== 'done')) {
    throw new Error('Earlier subfeatures in the schedule must finish first.');
  }
  if (typeof brief !== 'string' || !brief.trim()) throw new Error('Provide the subfeature scope, integration boundaries and report paths.');
  const approved = schedule.workspaces?.[part.index];
  const workspace = await realpath(requestedWorkspace ?? approved ?? parentWorkspace);
  if (!(await stat(workspace)).isDirectory() || (approved && path.relative(approved, workspace) !== '')) {
    throw new Error('Use the workspace assigned to this subfeature.');
  }
  const request = await recordOnce(path.join(part.dir, 'assignment.json'), { workspace, brief, requestId: randomUUID() });
  if (request.workspace !== workspace || request.brief !== brief) throw new Error('Resume the existing subfeature assignment with its original workspace and brief.');
  return { ...request, path: part.path, name: part.name, parentPath: part.parentPath, parentThread, thread: parts[part.index - 1].thread };
}

export async function registerPart(feature, rawPath, caller, requestId) {
  const part = await resolvePart(feature, rawPath);
  const request = await readJson(path.join(part.dir, 'assignment.json'));
  if (!request) throw new Error('The parent coordinator must dispatch this subfeature first.');
  const thread = threadId(caller);
  const ownerFile = path.join(part.dir, 'coordinator.json');
  let owner = await readJson(ownerFile);
  if (!owner) {
    if (request.requestId !== requestId) throw new Error('Use the assignment from the subfeature launch message.');
    owner = await recordOnce(ownerFile, { thread });
  }
  if (owner.thread !== thread) throw new Error('This subfeature belongs to a different coordinator.');
  return { ...request, path: part.path, name: part.name, parentPath: part.parentPath, depth: part.depth, dir: part.dir };
}

export function enabledSharedRoles(plan) {
  const roles = plan?.roles ?? [];
  const enabled = new Set(plan?.enabledRoles ?? []);
  return roles.filter((role) => role?.shared === true && enabled.has(role.id))
    .map(({ id, label, prompt, sharedRules }) => ({
      id,
      label,
      prompt,
      ...(typeof sharedRules === 'string' && sharedRules.trim() ? { sharedRules } : {}),
    }));
}

export async function partContext(feature, rawPath, caller, requestId) {
  const request = await registerPart(feature, rawPath, caller, requestId);
  const stages = crewPartSteps(feature.crew, request.path, request.name);
  const nestedNames = await childNames(feature, request.path);
  const nested = nestedNames.length ? await subfeatureState(feature, request.path) : null;
  const parentOwner = request.parentPath ? await readJson(path.join(partDirectory(feature, request.parentPath), 'coordinator.json')) : null;
  return {
    path: request.path,
    parentPath: request.parentPath,
    parentCoordinator: parentOwner?.thread ?? null,
    depth: request.depth,
    maxDepth: maxSubfeatureDepth,
    name: request.name,
    workspace: request.workspace,
    brief: request.brief,
    requestId: request.requestId,
    stages,
    roles: feature.crew.roles ?? crewRoles,
    sharedRoles: enabledSharedRoles(feature.crew),
    maxIterations: crewIterationLimit(feature.crew.maxIterations),
    team: feature.crew.team,
    roleTaskNames: crewRoleTaskNames(feature.crew),
    journal: feature.journal,
    progress: await readJson(path.join(request.dir, 'progress.json')),
    subfeatures: nestedNames,
    ...(nested ? { schedule: nested.schedule, children: nested.parts } : {}),
  };
}

export async function reportPart(feature, rawPath, caller, input) {
  const ctx = await partContext(feature, rawPath, caller);
  const keys = ctx.stages.map(s => s.key);
  const hasChildren = ctx.subfeatures.length > 0;
  const validStep = (value) => keys.includes(value) || (hasChildren && value === 'subfeatures');
  if (!Array.isArray(input.completed) || input.completed.some(key => !keys.includes(key))
    || (['running', 'waiting'].includes(input.kind) && !validStep(input.step))
    || (input.rework && !keys.includes(input.rework.from))) {
    throw new Error('Use only this subfeature’s stage keys.');
  }
  let normalizedInput = input;
  if (input.kind === 'done') {
    if (hasChildren) {
      const unfinished = (ctx.children ?? []).some((child) => child.progress?.kind !== 'done');
      if (unfinished) throw new Error('Wait for all nested subfeature coordinators to finish.');
      if (!input.summary?.trim()) throw new Error('Include a handoff summary before finishing.');
      normalizedInput = { ...input, completed: keys };
    } else if (!keys.every(key => input.completed.includes(key)) || !input.summary?.trim()) {
      throw new Error('Complete all assigned stages and include a handoff summary before finishing.');
    }
  }
  const next = crewSnapshot(feature.crew, normalizedInput, ctx.progress, undefined, { steps: ctx.stages, subfeatureSplit: hasChildren });
  if (ctx.progress?.kind === 'done') {
    if (next.kind === 'done' && ctx.progress.summary === next.summary) {
      return { snapshot: ctx.progress, notifyThread: ctx.parentCoordinator, parentPath: ctx.parentPath, path: ctx.path, name: ctx.name };
    }
    throw new Error('This subfeature is already complete.');
  }
  const parentClosed = ctx.parentPath
    ? ['done', 'stopped'].includes((await readJson(path.join(partDirectory(feature, ctx.parentPath), 'progress.json')))?.kind)
    : ['done', 'stopped'].includes((await readJson(path.join(path.dirname(feature.journal), 'status.json')))?.kind);
  if (parentClosed || !(await readJson(path.join(path.dirname(feature.journal), 'status.json')))) {
    throw new Error('This Crew run is closed.');
  }
  await writeJson(path.join(partDirectory(feature, ctx.path), 'progress.json'), next);
  return { snapshot: next, notifyThread: ctx.parentCoordinator, parentPath: ctx.parentPath, path: ctx.path, name: ctx.name };
}
