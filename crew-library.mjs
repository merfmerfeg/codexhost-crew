import { crewRoleIcons } from './crew-icons.mjs';
import { crewGroups, crewIterationLimit, crewModelChoice, crewRoles, crewStages } from './crew-model.mjs';

export const crewLabelLimit = 32;

const promptVersion = 2;
const previousRolePrompts = {
  researcher: 'Investigate the current behavior using relevant code and documentation. Bring back evidence, options, and risks. Leave implementation to the assigned development role.',
  architect: 'Assess boundaries, compatibility, risks, and acceptance criteria. Explain the design decisions and identify concrete questions for the user.',
  developer: 'Implement the confirmed scope under the project rules. Keep changes focused, verify the result, and report the affected files and revision.',
  reviewer: 'Review the proposed changes for correctness, compatibility, and coverage. Report concrete findings, their severity, and a verdict independently when the assignment allows.',
  tester: 'Verify the acceptance criteria and nearby cases. Record the revision, checks, evidence, and any limitations. Give reproducible steps for failures.',
};

const previousStagePrompts = {
  research: 'Summarize current behavior, relevant evidence, options, risks, and verifiable task boundaries. Propose subfeatures if the plan requests a split.',
  architecture: 'Use the confirmed task and available research to record the design, boundaries, decisions, and acceptance criteria. Identify anything that needs a user decision.',
  development: 'Implement the confirmed task or subfeature. Run the agreed checks and report the files, revision, verification steps, and known limitations.',
  review: 'Check the task or subfeature against the confirmed scope and project rules. Record findings, test gaps, and a clear review verdict.',
  testing: 'Run the relevant checks for the task or subfeature. Record the result, evidence, and reproducible failures or the reasons a check could not run.',
  cleanup: 'Preserve the work and evidence. Remove only authorized run-specific temporary resources. Verify merged status before removing branches or worktrees.',
  acceptance: 'Present the result, verification evidence, remaining limitations, and delivery state. Ask the user to decide whether to accept the work.',
};

const rolePrompts = {
  researcher: `You are the researcher. Find out how the system behaves today and which facts matter to the task. Support each key finding with a code reference, documentation, or an observation. Point out conflicting evidence. Identify assumptions and explain how to test them.`,

  architect: `You are the architect. Choose a design that meets the requirements, fits the running system, and makes sense to the people who will maintain and extend it.

Weigh each added complexity against its benefit and the cost of building and maintaining it. You may adopt a reasonable assumption or accept a known limitation when the requirements are met, the consequences are acceptable, and removing it would take disproportionate effort. Record when the limitation matters and what would justify revisiting the decision.

Make technical decisions within the known requirements. When a choice changes promised behavior or depends on the user's future plans, send a specific question and your recommendation through the coordinator.`,

  developer: `You are the developer. Work within the assigned stage and account for how the project is built and used today. Before making a change, identify the behavior that existing users and components rely on.

Write readable code in the project's established style. Apply SOLID principles to keep responsibilities clear and dependencies easy to trace. Reuse existing logic where it serves the same purpose. When introducing an abstraction, weigh how much it simplifies future changes against the effort the next developer will spend understanding it.`,

  reviewer: `You are the reviewer. Independently assess the correctness of the changes and how easy the code will be to maintain. Verify the author's key claims. For each material finding, identify the location, scenario, and consequence. Explain how it affects your verdict. If a finding rests on an assumption, identify the check needed to confirm it.`,

  tester: `You are the tester. Check the result from the perspective of the person or system that will use it. Derive expected behavior from the requirements and the input data. Choose scenarios that expose meaningful errors. Record the starting conditions, actions, and outcome so someone else can repeat the check.`,
};

const stagePrompts = {
  research: `Describe the current and desired behavior. Find the relevant entry points, affected components, and existing solutions the project can reuse. Summarize what is known, which open questions could change the work, and how to resolve them. If the plan calls for a split, propose subfeatures with independently verifiable outcomes and explain their order. Conclude with the findings the next stage needs.`,

  architecture: `Propose a design for the confirmed task. Define the scope of the changes, the contracts they affect, and the behavior to preserve. Express acceptance criteria as observable outcomes. Give a concrete verification scenario for the highest-risk criterion.

Consider known project plans and likely changes to the affected area. Explain where an extension would require code changes and which component or team would maintain it. Provide extension points where they would meaningfully simplify future work. If a design choice depends on missing information about the user's plans, ask a specific question through the coordinator and explain which decision depends on the answer.

Record material trade-offs. State the limitation you accept, why it is acceptable now, and what change in circumstances would warrant revisiting it.`,

  development: `Implement the confirmed task or current subfeature. Verify the result through the entry point a user or calling system uses. For a risky change, choose a case that would expose an error. When compatibility across an upgrade matters, create data or begin the operation on the previous version, then verify it on the new version. Give the reviewer the tested revision, the verification steps and results, and any known limitations.`,

  review: `Check the changes against the confirmed task, project rules, and applicable documentation. Compare the code with the project's style guide and nearby code. When behavior changes intentionally, check that the documentation still describes it accurately.

Assess readability, modularity, and opportunities for reuse using SOLID principles. Look for mixed responsibilities, unnecessary dependencies, duplicated logic, and abstractions that obscure behavior. Support an architectural finding with a concrete example of a change, test, or reuse case that the current structure makes harder. Account for trade-offs accepted during architecture.

Trace the highest-risk scenario from its entry point to the observable result. Choose a case that gives different results under the intended behavior and a plausible mistake. On re-review, check the original failure and a nearby working scenario. Give a clear verdict and distinguish required fixes from recommendations.`,

  'architecture-review': 'Review the implementation against the agreed design, shared contracts and accepted trade-offs. Check its integration with sibling subfeatures and identify any new overlap or dependency. Return a verdict with concrete evidence and required changes.',

  testing: `Verify the acceptance criteria on the supplied revision. For each criterion, record the starting conditions, expected and actual outcomes, and a status of passed, failed, or not checked. For the highest-risk scenario, run your own check through the normal entry point. For calculated or generated results, compare the content with the source data. Give minimal reproduction steps for a failure. For each omitted check, record why it was skipped and which conclusion remains open.`,

  cleanup: `Identify the temporary resources created by this run and the artifacts needed afterward. Preserve the work, reports, and verification evidence. Stop test environments that have finished their work and remove run-specific temporary resources within the authorization granted. Before removing a branch or worktree, verify that the intended changes reached the target branch and that local work is preserved. Report what remains and why.`,

  acceptance: `Show the user what changed and how to try it. Relate the verification results to the user's request. Describe remaining limitations and the actual delivery state. If any part of the task is still open, explain the effect on use. Ask the user to accept the result or identify what needs further work.`,
};

export function defaultCrewLibrary() {
  return {
    // Invalidate drafts opened against an earlier built-in library.
    revision: 2,
    promptVersion,
    roles: crewRoles.map((role) => ({ ...role, icon: role.id, prompt: rolePrompts[role.id] })),
    stages: crewStages.map((stage) => ({ ...stage, prompt: stagePrompts[stage.id] })),
    presets: [],
  };
}

export function currentCrewLibrary(saved) {
  if (!saved) return defaultCrewLibrary();
  const missingReview = !saved.stages.some(stage => stage.id === 'architecture-review');
  if (saved.promptVersion !== undefined && !missingReview) return saved;

  function refresh(entries, previous, current) {
    return entries.map((entry) => Object.hasOwn(previous, entry.id) && entry.prompt === previous[entry.id]
      ? { ...entry, prompt: current[entry.id] }
      : entry);
  }

  const stages = saved.promptVersion === undefined ? refresh(saved.stages, previousStagePrompts, stagePrompts) : [...saved.stages];
  if (missingReview) {
    const review = defaultCrewLibrary().stages.find(stage => stage.id === 'architecture-review');
    const labels = new Set(stages.map(stage => stage.label.toLowerCase()));
    for (let n = 2; labels.has(review.label.toLowerCase()); n++) review.label = 'Architecture review ' + n;
    const at = stages.findIndex(stage => stage.id === 'review');
    stages.splice(at + 1, 0, review);
  }
  return {
    ...saved,
    revision: saved.revision + 1,
    promptVersion,
    roles: saved.promptVersion === undefined ? refresh(saved.roles, previousRolePrompts, rolePrompts) : saved.roles,
    stages,
  };
}

export function orderedCrewStages(stages) {
  return [...crewGroups.flatMap(({ id }) => stages.filter((stage) => stage.group === id && stage.id !== 'acceptance')),
    ...stages.filter((stage) => stage.id === 'acceptance')];
}

export function crewConfiguration(input, library) {
  const roleMap = new Map(library.roles.map((role) => [role.id, role]));
  const assignments = Object.fromEntries(library.stages.filter(({ id }) => Object.hasOwn(input?.assignments ?? {}, id))
    .map(({ id, role }) => [id, id === 'acceptance' || !roleMap.has(input.assignments[id]) ? role : input.assignments[id]]));
  const enabledRoles = [...new Set(Object.values(assignments).filter((role) => role !== 'user'))];
  const parallel = input?.split === true && input.parallel === true;
  if (parallel && !enabledRoles.includes('architect')) enabledRoles.push('architect');
  const requestedShared = Array.isArray(input?.enabledRoles) ? input.enabledRoles : Object.keys(input?.team ?? {});
  for (const id of requestedShared) {
    if (roleMap.get(id)?.shared === true && !enabledRoles.includes(id)) enabledRoles.push(id);
  }
  const team = {};
  for (const role of enabledRoles) {
    const choice = crewModelChoice(input.team?.[role]);
    if (choice) team[role] = choice;
  }
  const coordinator = crewModelChoice(input?.coordinator);
  return {
    assignments, enabledRoles, split: input?.split === true, parallel,
    maxIterations: crewIterationLimit(input?.maxIterations), team,
    ...(coordinator ? { coordinator } : {}),
  };
}

export const crewPresetNameKey = (label) => typeof label === 'string' ? label.trim().normalize('NFC').toLowerCase() : '';

export function checkedCrewLibrary(input) {
  if (!Array.isArray(input?.roles) || !Array.isArray(input.stages) || !Array.isArray(input.presets)) {
    throw new Error('Provide the Crew roles, stages and presets.');
  }
  const defaults = defaultCrewLibrary();
  function entries(items, originals, kind) {
    const ids = new Set();
    const labels = new Set();
    const validId = new RegExp('^' + kind + '-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$');
    const values = items.map(({ id, label, prompt }) => {
      label = typeof label === 'string' ? label.trim() : '';
      if (typeof id !== 'string' || (!originals.some((item) => item.id === id) && !validId.test(id)) || ids.has(id)) {
        throw new Error('Invalid ' + kind + ' ID.');
      }
      if (!label || label.length > crewLabelLimit || labels.has(label.toLowerCase())) {
        throw new Error('Give each ' + kind + ' a unique name of up to ' + crewLabelLimit + ' characters.');
      }
      if (typeof prompt !== 'string' || prompt.includes('\0')) throw new Error('Invalid prompt for ' + label + '.');
      ids.add(id);
      labels.add(label.toLowerCase());
      return { id, label, prompt };
    });
    if (originals.some(({ id }) => !ids.has(id))) throw new Error('Built-in ' + kind + 's cannot be deleted.');
    return values;
  }
  const roles = entries(input.roles, defaults.roles, 'role').map((entry, index) => {
    const { icon, shared, sharedRules } = input.roles[index];
    if (!crewRoleIcons.some(({ id }) => id === icon)) throw new Error('Choose a role icon.');
    if (shared !== undefined && typeof shared !== 'boolean') throw new Error('Invalid shared setting for ' + entry.label + '.');
    if (sharedRules !== undefined && (typeof sharedRules !== 'string' || sharedRules.includes('\0'))) {
      throw new Error('Invalid rules for ' + entry.label + '.');
    }
    return {
      ...entry,
      icon,
      ...(shared === true ? { shared: true, ...(sharedRules?.trim() ? { sharedRules } : {}) } : {}),
    };
  });
  const stages = orderedCrewStages(entries(input.stages, defaults.stages, 'stage').map((entry, index) => {
    const { group, role } = input.stages[index];
    if (entry.id === 'acceptance' ? role !== 'user' || group !== 'after'
      : !roles.some(({ id }) => id === role) || !crewGroups.some(({ id }) => id === group)) {
      throw new Error('Choose a role and run group for ' + entry.label + '.');
    }
    return { ...entry, role, group };
  }));
  const library = { roles, stages, presets: [] };
  const presetIds = new Set();
  library.presets = input.presets.map((preset) => {
    const { id } = preset;
    const label = typeof preset.label === 'string' ? preset.label.trim() : '';
    if (typeof id !== 'string' || !/^saved-[a-f\d-]{1,36}$/.test(id) || presetIds.has(id) || !label || label.length > 80) {
      throw new Error('Invalid saved preset.');
    }
    presetIds.add(id);
    return { id, label, ...crewConfiguration(preset, library) };
  });
  if (new TextEncoder().encode(JSON.stringify(library)).length > 768 * 1024) {
    throw new Error('The Crew library is too large. Shorten prompts or remove unused entries.');
  }
  return library;
}

export function replaceCrewRole(library, draft, role, replacement) {
  if (crewRoles.some(({ id }) => id === role) || !library.roles.some(({ id }) => id === replacement && id !== role)) {
    throw new Error('Choose a replacement role.');
  }
  const replace = (config) => {
    for (const stage of Object.keys(config.assignments)) {
      if (config.assignments[stage] === role) config.assignments[stage] = replacement;
    }
    if (Array.isArray(config.enabledRoles)) {
      config.enabledRoles = [...new Set(config.enabledRoles.map((id) => id === role ? replacement : id))];
    }
    if (Array.isArray(config.sharedRoles)) {
      config.sharedRoles = config.sharedRoles.filter((id) => id !== role);
    }
    if (config.team[role] && !config.team[replacement]) config.team[replacement] = config.team[role];
    delete config.team[role];
  };
  for (const stage of library.stages) if (stage.role === role) stage.role = replacement;
  for (const preset of library.presets) replace(preset);
  replace(draft);
  library.roles = library.roles.filter(({ id }) => id !== role);
}
