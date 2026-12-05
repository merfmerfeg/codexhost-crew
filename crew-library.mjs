import { crewRoleIcons } from './crew-icons.mjs';
import { crewGroups, crewModelChoice, crewRoles, crewStages } from './crew-model.mjs';

export const crewLabelLimit = 32;

const rolePrompts = {
  researcher: 'Investigate the current behavior using relevant code and documentation. Bring back evidence, options, and risks. Leave implementation to the assigned development role.',
  architect: 'Assess boundaries, compatibility, risks, and acceptance criteria. Explain the design decisions and identify concrete questions for the user.',
  developer: 'Implement the confirmed scope under the project rules. Keep changes focused, verify the result, and report the affected files and revision.',
  reviewer: 'Review the proposed changes for correctness, compatibility, and coverage. Report concrete findings, their severity, and a verdict independently when the assignment allows.',
  tester: 'Verify the acceptance criteria and nearby cases. Record the revision, checks, evidence, and any limitations. Give reproducible steps for failures.',
};

const stagePrompts = {
  research: 'Summarize current behavior, relevant evidence, options, risks, and verifiable task boundaries. Propose subfeatures if the plan requests a split.',
  architecture: 'Use the confirmed task and available research to record the design, boundaries, decisions, and acceptance criteria. Identify anything that needs a user decision.',
  development: 'Implement the confirmed task or subfeature. Run the agreed checks and report the files, revision, verification steps, and known limitations.',
  review: 'Check the task or subfeature against the confirmed scope and project rules. Record findings, test gaps, and a clear review verdict.',
  testing: 'Run the relevant checks for the task or subfeature. Record the result, evidence, and reproducible failures or the reasons a check could not run.',
  cleanup: 'Preserve the work and evidence. Remove only authorized run-specific temporary resources. Verify merged status before removing branches or worktrees.',
  acceptance: 'Present the result, verification evidence, remaining limitations, and delivery state. Ask the user to decide whether to accept the work.',
};

export function defaultCrewLibrary() {
  return {
    revision: 0,
    roles: crewRoles.map((role) => ({ ...role, icon: role.id, prompt: rolePrompts[role.id] })),
    stages: crewStages.map((stage) => ({ ...stage, prompt: stagePrompts[stage.id] })),
    presets: [],
  };
}

export function orderedCrewStages(stages) {
  return [...crewGroups.flatMap(({ id }) => stages.filter((stage) => stage.group === id && stage.id !== 'acceptance')),
    ...stages.filter((stage) => stage.id === 'acceptance')];
}

export function crewConfiguration(input, library) {
  const roles = new Set(library.roles.map(({ id }) => id));
  const assignments = Object.fromEntries(library.stages.filter(({ id }) => Object.hasOwn(input?.assignments ?? {}, id))
    .map(({ id, role }) => [id, id === 'acceptance' || !roles.has(input.assignments[id]) ? role : input.assignments[id]]));
  const enabledRoles = [...new Set(Object.values(assignments).filter((role) => role !== 'user'))];
  const team = {};
  for (const role of enabledRoles) {
    const choice = crewModelChoice(input.team?.[role]);
    if (choice) team[role] = choice;
  }
  return { assignments, enabledRoles, split: input?.split === true, team };
}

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
    const { icon } = input.roles[index];
    if (!crewRoleIcons.some(({ id }) => id === icon)) throw new Error('Choose a role icon.');
    return { ...entry, icon };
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
    if (config.team[role] && !config.team[replacement]) config.team[replacement] = config.team[role];
    delete config.team[role];
  };
  for (const stage of library.stages) if (stage.role === role) stage.role = replacement;
  for (const preset of library.presets) replace(preset);
  replace(draft);
  library.roles = library.roles.filter(({ id }) => id !== role);
}
