export const crewAttachmentLimit = 12;
export const crewAttachmentBytes = 32 * 1024 * 1024;
export const crewAttachmentChunk = 512 * 1024;
export const crewTitlePrefix = 'Crew · ';
export const defaultMaxIterations = 3;

// Missing in older plans and presets. Only an explicit null removes the limit.
export function crewIterationLimit(value = defaultMaxIterations) {
  if (value !== null && (!Number.isSafeInteger(value) || value < 1)) {
    throw new Error('Max iterations must be a positive whole number.');
  }
  return value;
}

export const crewRoles = [
  { id: 'researcher', label: 'Researcher' },
  { id: 'architect', label: 'Architect' },
  { id: 'developer', label: 'Developer' },
  { id: 'reviewer', label: 'Reviewer' },
  { id: 'tester', label: 'Tester' },
];

export const crewStages = [
  { id: 'research', label: 'Research', role: 'researcher', group: 'before' },
  { id: 'architecture', label: 'Architecture', role: 'architect', group: 'before' },
  { id: 'development', label: 'Development', role: 'developer', group: 'each' },
  { id: 'review', label: 'Code review', role: 'reviewer', group: 'each' },
  { id: 'architecture-review', label: 'Architecture review', role: 'architect', group: 'each' },
  { id: 'testing', label: 'Testing', role: 'tester', group: 'each' },
  { id: 'cleanup', label: 'Cleanup', role: 'developer', group: 'after' },
  { id: 'acceptance', label: 'Acceptance', role: 'user', group: 'after' },
];

export const crewPresets = [
  { id: 'bug', label: 'Bug fix', stages: ['development', 'review', 'testing', 'cleanup'], split: false },
  { id: 'feature', label: 'Feature', stages: ['research', 'development', 'review', 'testing', 'cleanup', 'acceptance'], split: false },
  { id: 'large', label: 'Large feature', stages: crewStages.map(({ id }) => id), split: true },
];
export const crewGroups = [
  { id: 'before', label: 'Before subfeatures' },
  { id: 'each', label: 'For each subfeature' },
  { id: 'after', label: 'After all subfeatures' },
];

const english = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
  т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const text = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function crewSlug(name) {
  return name.toLowerCase()
    .replace(/[а-яё]/g, (letter) => english[letter])
    .normalize('NFKD').replace(/\p{Mark}/gu, '')
    .replace(/[^a-z\d]+/g, '-').slice(0, 80).replace(/^-|-$/g, '') || 'feature';
}

export function crewName(description) {
  return text(text(description, 8000).split(/\r?\n/, 1)[0], 100);
}

export function crewFallbackName(description) {
  for (const sentence of description.split(/[\r\n]+|(?<=[.!?])\s+/u)) {
    const phrase = sentence.trim()
      .replace(/^(?:[-*]|\d+[.)]|#{1,6})\s+/u, '')
      .replace(/^(?:привет|здравствуй(?:те)?|hi|hey|hello)(?:\s*[,!.:]\s*|$)/iu, '')
      .replace(/^(?:ну(?:\s+что)?(?:\s*[,.:]\s*|\s+|$)|(?:смотри|слушай|так)\s*[,.:]\s*)/iu, '')
      .replace(/^(?:(?:нам|мне|нам с тобой)\s+(?:надо|нужно)|давай(?:те)?|надо|нужно|хочу(?:\s+чтобы)?|можешь|we need to|i want to|(?:can|could) you|let['’]s)(?:\s*[,.:]\s*|\s+|$)/iu, '')
      .replace(/^(?:пожалуйста|please)(?:\s*[,.:]\s*|\s+|$)/iu, '');
    if (!/[\p{L}\p{N}]/u.test(phrase)) continue;
    const words = phrase.split(/\s+/u).slice(0, 7);
    while (words.length > 1 && (words.join(' ').length > 72 || /^(?:и|или|с|в|для|по|на|and|or|in|to|the|with)$/iu.test(words.at(-1)))) {
      words.pop();
    }
    const name = words.join(' ').slice(0, 72).replace(/[\s,;:.!?]+$/u, '');
    return name.charAt(0).toUpperCase() + name.slice(1);
  }
  return 'New run';
}

export function crewSubfeatures(names) {
  if (!Array.isArray(names) || names.length > 50) throw new Error('Provide up to 50 subfeatures.');
  const clean = names.map((name) => text(name, 120)).filter(Boolean);
  if (new Set(clean.map((name) => name.toLowerCase())).size !== clean.length) {
    throw new Error('Give each subfeature a different name.');
  }
  return clean;
}

export function crewModelChoice(choice) {
  if (!choice || typeof choice.harness !== 'string' || !/^[a-z\d][a-z\d-]{0,63}$/i.test(choice.harness)
    || typeof choice.model !== 'string' || !choice.model.trim() || choice.model.length > 200 || /[\r\n\0]/.test(choice.model)
    || typeof choice.thinking !== 'string' || choice.thinking.length > 64 || /[\r\n\0]/.test(choice.thinking)) return null;
  return { harness: choice.harness, model: choice.model, thinking: choice.thinking };
}

export function crewRoleTaskNames(plan) {
  const roles = plan.roles ?? crewRoles;
  return Object.fromEntries(roles.flatMap(({ id, label }) => {
    const model = plan.team[id]?.model;
    if (!model) return [];
    const prefix = label + ' · ';
    const room = 120 - prefix.length;
    const name = model.length > room ? model.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…' : model;
    return [[id, prefix + name]];
  }));
}

export function checkedCrewPlan(input, library) {
  const roles = library?.roles ?? crewRoles;
  const definitions = library?.stages ?? crewStages;
  const description = text(input?.description, 8001);
  if (!description || description.length > 8000) throw new Error('Describe the task in up to 8,000 characters.');
  if (!Array.isArray(input.enabledRoles) || input.enabledRoles.some((id) => !roles.some((role) => role.id === id))) {
    throw new Error('Choose roles from the Crew team.');
  }
  const enabledRoles = [...new Set(input.enabledRoles)];
  const split = input.split === true;
  const parallel = split && input.parallel === true;
  if (parallel && !enabledRoles.includes('architect')) throw new Error('Choose the main architect for parallel planning.');
  const stageIds = Object.keys(input.assignments ?? {});
  if (!stageIds.length || stageIds.some((id) => !definitions.some((stage) => stage.id === id))) {
    throw new Error('Select at least one stage.');
  }
  const stages = definitions.filter(({ id }) => stageIds.includes(id)).map((stage) => {
    const role = input.assignments[stage.id];
    if (stage.role === 'user' ? role !== 'user' : !enabledRoles.includes(role)) {
      throw new Error('Choose an enabled role for ' + stage.label + '.');
    }
    return library ? { ...stage, role } : { id: stage.id, role };
  });
  const team = {};
  for (const id of enabledRoles) {
    const roleDef = roles.find((role) => role.id === id);
    const used = stages.some(({ role }) => role === id) || (parallel && id === 'architect') || roleDef?.shared === true;
    const chosen = input.team?.[id];
    if (!used && !chosen) continue;
    const choice = crewModelChoice(chosen);
    if (!choice) {
      throw new Error('Choose a provider and model for ' + roleDef.label + '.');
    }
    team[id] = choice;
  }
  let coordinator = null;
  if (input?.coordinator !== undefined && input.coordinator !== null) {
    coordinator = crewModelChoice(input.coordinator);
    if (!coordinator) throw new Error('Choose a provider and model for Coordinator.');
  }
  const name = text(input.name, 100) || crewName(description);
  return { name, slug: crewSlug(name), description, split, subfeatures: split ? crewSubfeatures(input.subfeatures) : [], stages, enabledRoles, team,
    ...(coordinator ? { coordinator } : {}),
    maxIterations: crewIterationLimit(input.maxIterations),
    ...(split && (library || typeof input.parallel === 'boolean') ? { subfeatureCoordinators: true, parallel } : {}),
    ...(library ? { roles: roles.filter(({ id }) => enabledRoles.includes(id)).map((role) => ({ ...role })) } : {}) };
}

export function crewPartSteps(plan, partPath, name) {
  const prefix = String(partPath);
  return plan.stages
    .map((entry) => ({ ...crewStages.find(({ id }) => id === entry.id), ...entry }))
    .filter(({ group }) => group === 'each')
    .map((step) => ({ ...step, key: prefix + '/' + step.id, subfeature: prefix, name }));
}

export function crewSteps(plan) {
  const steps = plan.stages.map((entry) => ({ ...crewStages.find(({ id }) => id === entry.id), ...entry }));
  if (!plan.split) return steps.map((step) => ({ ...step, key: step.id }));
  const perFeature = steps.filter(({ group }) => group === 'each');
  return [
    ...steps.filter(({ group }) => group === 'before').map((step) => ({ ...step, key: step.id })),
    ...plan.subfeatures.flatMap((name, index) => perFeature.map((step) => ({
      ...step, key: (index + 1) + '/' + step.id, subfeature: index + 1, name,
    }))),
    ...steps.filter(({ group }) => group === 'after').map((step) => ({ ...step, key: step.id })),
  ];
}

export const crewEscalationReasons = ['user_decision', 'architect', 'resource', 'conflict', 'split_approval'];

export function crewSnapshot(plan, input, previous, time = new Date().toISOString(), options = {}) {
  const active = input?.kind === 'running' || input?.kind === 'waiting';
  if (!active && !['done', 'stopped'].includes(input?.kind)) throw new Error('Invalid Crew run state.');
  const steps = options.steps ?? crewSteps(plan);
  const keys = steps.map(({ key }) => key);
  const step = active ? input.step : null;
  const awaitingSplit = input.kind === 'waiting' && step === 'split' && plan.split && !plan.subfeatures.length;
  const coordinating = step === 'subfeatures' && (options.subfeatureSplit || (plan.subfeatureCoordinators && plan.subfeatures.length));
  if (active && !keys.includes(step) && !coordinating && !awaitingSplit && !(input.kind === 'waiting' && step === 'confirm')) {
    throw new Error('Choose a step in the current Crew plan.');
  }
  if (!Array.isArray(input.completed) || input.completed.some((key) => !keys.includes(key))) {
    throw new Error('Use step keys from the current Crew plan.');
  }
  const completed = keys.filter((key) => key !== step && input.completed.includes(key));
  let rework = null;
  if (active && input.rework) {
    if (!keys.includes(input.rework.from)) throw new Error('Choose the step returning for rework.');
    rework = { from: input.rework.from, reason: text(input.rework.reason, 400) };
  }
  const waiting = text(input.waiting, 300);
  const escalation = input.kind === 'waiting' && typeof input.escalation === 'string' && input.escalation.trim()
    ? input.escalation.trim().toLowerCase() : null;
  if (escalation && !crewEscalationReasons.includes(escalation)) {
    throw new Error('Choose a valid escalation reason: ' + crewEscalationReasons.join(', ') + '.');
  }
  const summary = text(input.summary, 2500);
  const prior = previous?.version === 2 ? previous : null;
  const currentStep = steps.find(entry => entry.key === step);
  const priorStep = steps.find(entry => entry.key === prior?.step);
  const sameCycle = currentStep && priorStep && currentStep.subfeature === priorStep.subfeature
    && currentStep.group === priorStep.group && prior.kind === 'running';
  // Only leaving a failed check increments the round. Replaying a progress update keeps it.
  const returning = sameCycle && rework && prior.step === rework.from && step !== prior.step;
  const minimumRound = sameCycle ? prior.round + (returning ? 1 : 0) : 1;
  const round = active ? Math.max(minimumRound, Number.isSafeInteger(input.round) ? input.round : 1) : null;
  const limit = crewIterationLimit(plan.maxIterations);
  if (input.kind === 'running' && limit !== null && round > limit) {
    throw new Error('Iteration limit reached. Record waiting on the failed check and ask before starting another cycle.');
  }
  const facts = Array.isArray(input.facts) ? input.facts.slice(0, 12).map(({ label, value }) => ({
    label: text(label, 80), value: text(value, 300),
  })).filter(({ label, value }) => label && value) : [];
  const history = prior?.history ?? [];
  const changed = !prior || prior.kind !== input.kind || prior.step !== step || prior.round !== round
    || prior.waiting !== waiting || (prior.escalation ?? null) !== escalation
    || prior.rework?.reason !== rework?.reason
    || prior.rework?.from !== rework?.from || prior.completed.join() !== completed.join();
  const event = { at: time, kind: input.kind, step, round, note: text(input.note, 240) || waiting || rework?.reason || '' };
  return {
    version: 2, kind: input.kind, step, round, completed, waiting,
    ...(escalation ? { escalation } : {}),
    rework, summary, facts,
    startedAt: prior?.startedAt ?? time, updatedAt: changed ? time : prior.updatedAt,
    stepStartedAt: !prior || prior.step !== step || prior.round !== round ? time : prior.stepStartedAt,
    history: changed ? [...history, event] : history,
  };
}
