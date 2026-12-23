import { crewPartSteps, crewRoles, crewSteps } from './crew-model.mjs';
import { crewIcon, crewLevel, crewMeter, html } from './crew-icons.mjs';

const legacyStages = ['Start', 'Research', 'Architecture', 'Development', 'Code review', 'Testing',
  'Acceptance', 'Documentation', 'Merge and release', 'Cleanup', 'Cleanup review'];
const legacyRoles = ['user', 'developer', 'architect', 'developer', 'reviewer', 'tester',
  'architect', 'developer', 'developer', 'developer', 'reviewer'];
const timeLabel = (date) => date && Number.isFinite(Date.parse(date))
  ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(date)) : '';
const duration = (from, to) => {
  const minutes = Math.floor((Date.parse(to) - Date.parse(from)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 1) return '';
  const hours = Math.floor(minutes / 60);
  return (hours ? hours + ' h ' : '') + minutes % 60 + ' min';
};

function display(view) {
  if (view.crew) return { plan: view.crew, steps: crewSteps(view.crew), progress: view.progress };
  const progress = view.progress;
  return {
    plan: { split: false, subfeatures: [], enabledRoles: view.roles?.map(({ id }) => id) ?? [], team: view.choices ?? {} },
    steps: legacyStages.map((label, index) => ({ id: String(index), key: String(index), label, role: legacyRoles[index] })),
    progress: {
      ...progress,
      step: progress.current == null ? null : String(progress.current),
      completed: (progress.completed ?? []).map(String),
      rework: progress.rework ? { ...progress.rework, from: String(progress.rework.from) } : null,
      history: (progress.history ?? []).map((event) => ({ ...event, step: String(event.stage ?? event.current ?? '') })),
    },
  };
}

function collectLeafParts(parts) {
  const leaves = [];
  for (const part of parts ?? []) {
    if (part?.children?.length) leaves.push(...collectLeafParts(part.children));
    else if (part) leaves.push(part);
  }
  return leaves;
}

function collectCompletedKeys(parts) {
  const keys = [];
  for (const part of parts ?? []) {
    if (part?.progress?.completed) keys.push(...part.progress.completed);
    if (part?.children?.length) keys.push(...collectCompletedKeys(part.children));
  }
  return keys;
}

export function renderCrewPanel(root, view, api, layout) {
  const { plan, steps, progress } = display(view);
  const { mode, opened } = layout;
  const waiting = progress.kind === 'waiting';
  const stopped = progress.kind === 'stopped';
  const done = progress.kind === 'done' || progress.finished;
  const accepted = progress.completed.includes(view.crew ? 'acceptance' : '6');
  const terminal = done || stopped;
  const current = steps.find(({ key }) => key === progress.step);
  const parts = view.parts ?? [];
  const leafParts = collectLeafParts(parts);
  const phase = progress.step === 'subfeatures';
  const partStatus = (part) => part?.progress?.kind ?? (part?.thread ? 'running' : 'queued');
  const runningCount = leafParts.filter(part => partStatus(part) === 'running').length;
  const waitingCount = leafParts.filter(part => partStatus(part) === 'waiting').length;
  const completedKeys = new Set([...progress.completed, ...collectCompletedKeys(parts)]);
  const activeRole = current?.role;
  const roleDefinition = (role) => (plan.roles ?? crewRoles).find(({ id }) => id === role);
  const roleIcon = (role) => crewIcon(roleDefinition(role)?.icon ?? role);
  const provider = (id) => api.harnesses?.describe(id)?.name ?? (id === 'codex' ? 'Codex' : id);
  const assignment = (role) => {
    const choice = plan.team?.[role];
    const info = plan.modelInfo?.[role];
    return { name: roleDefinition(role)?.label ?? 'You', model: info?.label ?? choice?.model, level: choice?.thinking, levels: info?.levels ?? [],
      provider: choice ? provider(choice.harness) : '' };
  };
  const state = terminal ? (stopped ? 'stopped' : 'done') : waiting ? 'waiting' : 'active';
  const heading = stopped ? 'Stopped' : done ? (accepted ? 'Accepted' : 'Completed')
    : progress.step === 'split' ? 'Confirm subfeatures' : progress.step === 'confirm' ? 'Confirm the launch'
      : phase ? 'Subfeatures' : (current?.label ?? 'Preparing the plan') + (progress.round > 1 ? ' · round ' + progress.round : '');

  function row(label, status, meta = '', css = '', count = '') {
    const description = { done: 'Done', active: 'In progress', queued: 'Upcoming', rework: 'Sent back', waiting: 'Waiting for you', stopped: 'Stopped' }[status];
    return '<div class="cc-plan-row cc-' + status + ' ' + css + '"><span class="cc-plan-icon" role="img" aria-label="' + description + '">'
      + crewIcon(status) + '</span>' + (count ? '<span class="cc-plan-number">' + html(String(count)) + '</span>' : '')
      + '<span class="cc-plan-name">' + html(label) + '</span>' + (meta ? '<small>' + html(meta) + '</small>' : '') + '</div>';
  }
  function step(rowStep, nested = false, owner = progress) {
    const selected = owner.step === rowStep.key;
    const rewound = owner.rework?.from === rowStep.key;
    const status = selected ? (owner.kind === 'waiting' ? 'waiting' : 'active') : rewound ? 'rework'
      : completedKeys.has(rowStep.key) ? 'done' : 'queued';
    const meta = selected ? (duration(owner.stepStartedAt, new Date().toISOString()) || (owner.kind === 'waiting' ? 'waiting' : ''))
      : rewound ? 'sent back' : rowStep.role === 'user' && status !== 'done' ? 'your call' : '';
    return row(rowStep.label + (selected && owner.round > 1 ? ' · round ' + owner.round : ''),
      status, meta, nested ? 'cc-plan-nested' : '');
  }

  const note = (text, kind, nested = false) => text
    ? '<p class="cc-part-note cc-part-' + kind + (nested ? ' cc-part-nested' : '') + '">' + html(text) + '</p>' : '';
  const summaryNote = (text) => {
    if (!text) return '';
    const long = text.length > 220 || text.includes('\n');
    if (!long) return note(text, 'summary');
    return '<div class="cc-part-summary-wrap"><p class="cc-part-note cc-part-summary cc-part-clamped">'
      + html(text) + '</p><button type="button" class="cc-text-button cc-summary-toggle" data-cc-action="toggle-summary" aria-expanded="false">Show more</button></div>';
  };

  function renderPart(part, schedule, showWave, depth = 0) {
    const partPath = part.path ?? String(part.index);
    const partProgress = part.progress;
    const nested = view.crew ? crewPartSteps(plan, partPath, part.name) : [];
    const hasChildren = Boolean(part.children?.length);
    const rawStatus = partStatus(part);
    const completed = rawStatus === 'done' || (!part.thread && !hasChildren && nested.length > 0 && nested.every((item) => completedKeys.has(item.key)));
    const active = ['running', 'waiting'].includes(rawStatus);
    const status = ['waiting', 'stopped'].includes(rawStatus) ? rawStatus : active ? 'active' : completed ? 'done' : 'queued';
    const wave = schedule?.waves?.findIndex(members => members.includes(part.index)) ?? -1;
    const statusLabel = { active: 'In progress', waiting: 'Waiting', stopped: 'Stopped', done: 'Done', queued: 'Queued' }[status];
    const meta = [showWave && wave >= 0 ? 'Group ' + (wave + 1) : '', statusLabel].filter(Boolean).join(' · ');
    const label = row(part.name, status, meta, active ? 'cc-group-open' : '', partPath);
    const wait = partProgress?.waiting;
    const rework = partProgress?.rework;
    const handoff = summaryNote(partProgress?.summary);
    let body = '';
    if (hasChildren) {
      const childParallel = Boolean(part.schedule?.waves?.some((group) => group.length > 1));
      const parentNotes = note(wait, 'waiting') + note(rework?.reason, 'rework');
      body = parentNotes + '<div class="cc-plan-children">'
        + part.children.map((child) => renderPart(child, part.schedule, childParallel, depth + 1)).join('')
        + '</div>';
    } else {
      const rowKeys = new Set(nested.map(({ key }) => key));
      const notes = (!rowKeys.has(partProgress?.step) ? note(wait, 'waiting') : '')
        + (!rowKeys.has(rework?.from) ? note(rework?.reason, 'rework') : '');
      body = notes + nested.map((item) => step(item, true, partProgress ?? progress)
        + (item.key === partProgress?.step ? note(wait, 'waiting', true) : '')
        + (item.key === rework?.from ? note(rework.reason, 'rework', true) : '')).join('');
    }
    if (terminal || status === 'done' || status === 'stopped') {
      return body || handoff ? '<details class="cc-plan-details"><summary>' + label + '</summary>' + handoff + body + '</details>' : label;
    }
    return label + (active ? body : '');
  }

  const groups = plan.subfeatures.map((part, index) => {
    const subfeature = index + 1;
    const nested = steps.filter((item) => item.subfeature === subfeature);
    const child = parts[index];
    const completed = child ? partStatus(child) === 'done' : nested.length > 0 && nested.every((item) => completedKeys.has(item.key));
    const active = child ? ['running', 'waiting'].includes(partStatus(child)) : current?.subfeature === subfeature;
    const status = child && ['waiting', 'stopped'].includes(partStatus(child)) ? partStatus(child)
      : active ? 'active' : completed ? 'done' : 'queued';
    return { part, nested, subfeature, child, completed, active, status };
  });
  const before = steps.filter((item) => item.group === 'before');
  const after = steps.filter((item) => item.group === 'after');
  const segment = (status) => '<i class="cc-segment-' + status + '"></i>';
  const segmentStep = (item) => segment(progress.completed.includes(item.key) ? 'done'
    : progress.step === item.key ? state : 'queued');
  const allSegments = plan.split ? before.map(segmentStep).join('')
    + groups.map((group) => segment(group.status)).join('')
    + after.map(segmentStep).join('') : steps.map(segmentStep).join('');
  const bar = '<div aria-hidden="true" class="cc-progress-bar">' + allSegments + '</div>';
  const planHeader = '<h3 class="cc-section-title">Plan' + (timeLabel(progress.startedAt) ? '<small>started '
    + html(timeLabel(progress.startedAt)) + '</small>' : '') + '</h3>';
  const groupedPlan = plan.split ? before.map((item) => step(item)).join('')
    + '<h4 class="cc-plan-group">Subfeatures<small>' + groups.filter((item) => item.completed).length + ' of ' + groups.length + ' done</small></h4>'
    + (groups.length ? groups.map((group) => {
      if (group.child) return renderPart(group.child, view.schedule, plan.parallel, 0);
      const statusLabel = { active: 'In progress', waiting: 'Waiting', stopped: 'Stopped', done: 'Done', queued: 'Queued' }[group.status];
      const label = row(group.part, group.status, statusLabel, group.active ? 'cc-group-open' : '', group.subfeature);
      const rows = group.nested.map((item) => step(item, true, progress)).join('');
      if (terminal || group.status === 'done' || group.status === 'stopped') {
        return rows ? '<details class="cc-plan-details"><summary>' + label + '</summary>' + rows + '</details>' : label;
      }
      return label + (group.active ? rows : '');
    }).join('')
      : row(progress.step === 'split' ? 'Confirm the proposed split' : 'To be planned', progress.step === 'split' ? 'waiting' : 'queued'))
    + after.map((item) => step(item)).join('') : steps.map((item) => step(item)).join('');

  const now = assignment(activeRole);
  const waitText = progress.waiting || (phase ? (plan.parallel && !view.schedule ? 'Awaiting the main architect’s decision'
    : runningCount + ' running · ' + waitingCount + ' waiting')
    : waiting ? 'Waiting for you · reply in chat' : 'In progress');
  let card = '';
  if (terminal) {
    const elapsed = duration(progress.startedAt, progress.updatedAt);
    card = '<section class="cc-now cc-end"><h3>' + crewIcon(state, 24) + html(heading) + '</h3>'
      + (elapsed || groups.length ? '<small>' + html([elapsed, groups.length ? groups.length + ' subfeatures' : ''].filter(Boolean).join(' · ')) + '</small>' : '')
      + (progress.summary ? '<p>' + html(progress.summary) + '</p>' : '')
      + ((progress.facts ?? []).length ? '<dl>' + progress.facts.map(({ label, value }) => '<dt>' + html(label) + '</dt><dd>' + html(value) + '</dd>').join('') + '</dl>' : '') + '</section>';
  } else {
    const elapsed = duration(progress.stepStartedAt, new Date().toISOString());
    card = '<section class="cc-now"><div class="cc-now-lead">'
      + (current?.subfeature ? '<div class="cc-now-meta"><small>Subfeature ' + current.subfeature + ' of ' + groups.length
        + '</small><small>' + html(elapsed) + '</small></div><p class="cc-current-piece">' + html(current.name) + '</p>' : '')
      + '<h3>' + html(heading) + '</h3><p class="cc-now-state">' + (waiting ? crewIcon('waiting', 14) : '<span class="cc-pulse"></span>') + html(waitText) + '</p></div>'
      + bar
      + (activeRole && activeRole !== 'user' ? '<div class="cc-current-role"><span class="cc-role-tile">' + roleIcon(activeRole) + '</span>'
        + '<div><small>' + html([now.name, now.provider].filter(Boolean).join(' · ')) + '</small><p>' + html(now.model ?? '') + '</p></div>'
        + (now.level ? '<small class="cc-reasoning">' + (now.levels.length ? crewMeter(now.levels, now.level) : '') + html(crewLevel(now.level)) + '</small>' : '') + '</div>' : '') + '</section>';
  }
  const rework = progress.rework ? '<div class="cc-rework-callout">' + crewIcon('rework')
    + '<div>Sent back for rework' + (progress.rework.reason ? '<small>' + html(progress.rework.reason) + '</small>' : '') + '</div></div>' : '';
  const activeLeafStages = new Set(leafParts
    .filter((part) => part.progress?.kind === 'running' && typeof part.progress.step === 'string')
    .map((part) => part.progress.step.split('/').at(-1)));
  const visibleTeamRoles = plan.enabledRoles.filter((role) => !view.crew || (plan.parallel && role === 'architect')
    || roleDefinition(role)?.shared === true || plan.stages.some((item) => item.role === role));
  const renderTeamRole = (role) => {
    const detail = assignment(role);
    const isShared = roleDefinition(role)?.shared === true;
    const roleSteps = steps.filter((item) => item.role === role);
    const stageIds = new Set(plan.stages.filter((item) => item.role === role).map(({ id }) => id));
    const working = [...stageIds].some((id) => activeLeafStages.has(id));
    const roleState = working ? 'working' : activeRole === role ? (waiting ? 'waiting' : 'working')
      : roleSteps.length && roleSteps.every((item) => completedKeys.has(item.key)) ? 'done'
      : isShared && !roleSteps.length ? 'shared' : 'queued';
    const details = [detail.provider, detail.model, detail.level ? crewLevel(detail.level) : ''].filter(Boolean).join(' · ');
    const assignedStages = [...(isShared ? ['Shared · on-demand'] : []), ...new Set(roleSteps.map(({ label }) => label))].join(' · ');
    return '<div class="cc-team-person' + (roleState === 'working' ? ' cc-on' : '') + '">' + roleIcon(role) + '<div>'
      + html(detail.name) + (details ? '<small>' + html(details) + '</small>' : '')
      + (assignedStages ? '<small class="cc-role-assignments" hidden>' + html(assignedStages) + '</small>' : '')
      + '</div><small>' + roleState + '</small></div>';
  };
  const coordinatorRow = plan.coordinator?.harness ? (() => {
    const choice = plan.coordinator;
    const info = plan.modelInfo?._coordinator;
    const details = [provider(choice.harness), info?.label ?? choice.model, choice.thinking ? crewLevel(choice.thinking) : ''].filter(Boolean).join(' · ');
    return '<div class="cc-team-person">' + crewIcon('crew') + '<div>Coordinator'
      + (details ? '<small>' + html(details) + '</small>' : '')
      + '<small class="cc-role-assignments" hidden>Main &amp; subfeature coordinators</small>'
      + '</div><small>' + (terminal ? (stopped ? 'stopped' : 'done') : 'active') + '</small></div>';
  })() : '';
  const stageTeamRoles = visibleTeamRoles.filter((role) => roleDefinition(role)?.shared !== true);
  const sharedTeamRoles = visibleTeamRoles.filter((role) => roleDefinition(role)?.shared === true);
  const team = coordinatorRow + stageTeamRoles.map(renderTeamRole).join('');
  const sharedTeam = sharedTeamRoles.length
    ? '<div class="cc-panel-shared"><h4 class="cc-plan-group">Shared on-demand roles</h4>'
      + '<p class="cc-shared-note">All coordinators receive these roles automatically.</p>'
      + '<div class="cc-team-rows">' + sharedTeamRoles.map(renderTeamRole).join('') + '</div></div>'
    : '';
  const history = terminal && progress.history?.length ? '<section class="cc-history"><h3 class="cc-section-title">History</h3>'
    + progress.history.map((event) => {
      const entry = steps.find(({ key }) => key === event.step);
      return '<p><time>' + html(timeLabel(event.at)) + '</time>'
        + html([entry?.name, entry?.label, event.round > 1 ? 'round ' + event.round : '',
          event.note || event.kind].filter(Boolean).join(' · ')) + '</p>';
    }).join('') + '</section>' : '';
  const contents = '<div class="cc-panel-content"><div class="cc-now-column">' + card + rework + '</div><section class="cc-plan">'
    + planHeader + groupedPlan + '</section>' + (team || sharedTeam ? '<section class="cc-panel-team"><h3 class="cc-section-title">Team'
      + '<button class="cc-text-button cc-roles-action" type="button" data-cc-action="roles" aria-expanded="false">Roles</button></h3>'
      + (team ? '<div class="cc-team-rows">' + team + '</div>' : '') + sharedTeam + '</section>' : '') + history + '</div>';
  const marker = '<span class="cc-panel-label">' + crewIcon('crew', 12) + 'Crew' + (terminal ? ' · finished' : '') + '</span>';
  const action = (actionName, icon, label) => '<button type="button" class="cc-icon-button" data-cc-action="' + actionName
    + '" aria-label="' + label + '" title="' + label + '">' + crewIcon(icon) + '</button>';
  const menu = action('menu', 'more', 'More');
  if (mode === 'rail') {
    root.innerHTML = '<header class="cc-panel-header"><div>' + marker + '<p>' + html(view.title) + '</p></div>'
      + action('collapse', 'strip', 'Collapse to strip') + menu + '</header>' + contents;
  } else if (mode === 'sidebar') {
    root.innerHTML = '<header class="cc-panel-header"><div><p>' + html(view.title) + '</p></div>'
      + menu + '</header>' + contents;
  } else if (opened) {
    root.innerHTML = '<div class="cc-strip"><header class="cc-panel-header"><div>' + marker + '<p>' + html(view.title) + '</p></div>'
      + menu + action('toggle', 'up', 'Collapse') + '</header></div><section class="cc-sheet">' + contents + '</section>';
  } else {
    root.innerHTML = '<div class="cc-strip"><button type="button" class="cc-strip-toggle" aria-expanded="' + Boolean(opened)
      + '" data-cc-action="toggle">' + crewIcon(state) + '<span class="cc-strip-copy"><span>Crew · ' + html(view.title)
      + '</span><span>' + (current?.subfeature ? '<small class="cc-strip-index">' + current.subfeature + '/' + groups.length + '</small>' : '')
      + '<strong>' + html(heading) + '</strong></span></span>'
      + bar + '<small>' + (!terminal ? html(waitText) : '') + '</small>' + crewIcon('down') + '</button></div>';
  }
  root.onclick = async (event) => {
    const control = event.target.closest('[data-cc-action]');
    if (!control) return;
    const cmd = control.dataset.ccAction;
    if (cmd === 'toggle' || cmd === 'collapse') { layout.change(cmd); return; }
    if (cmd === 'toggle-summary') {
      const text = control.previousElementSibling;
      const expanded = control.getAttribute('aria-expanded') === 'true';
      control.setAttribute('aria-expanded', String(!expanded));
      control.textContent = expanded ? 'Show more' : 'Show less';
      text?.classList.toggle('cc-part-clamped', expanded);
      return;
    }
    if (cmd === 'roles') {
      const show = control.getAttribute('aria-expanded') !== 'true';
      control.setAttribute('aria-expanded', String(show));
      for (const item of root.querySelectorAll('.cc-role-assignments')) item.hidden = !show;
    }
    if (cmd === 'menu') {
      const existing = root.querySelector('.cc-panel-menu');
      if (existing) { existing.remove(); return; }
      const items = document.createElement('div');
      items.className = 'cc-panel-menu';
      items.innerHTML = '<button type="button" class="cc-option" data-cc-action="copy">Copy run summary</button>'
        + (mode === 'strip' && layout.canExpand ? '<button type="button" class="cc-option" data-cc-action="rail">Show side panel</button>' : '');
      control.parentElement.append(items);
      items.querySelector('button')?.focus();
    }
    if (cmd === 'rail') layout.change('rail');
    if (cmd === 'copy') {
      try {
        await navigator.clipboard.writeText([view.title, heading, progress.summary || progress.waiting].filter(Boolean).join('\n'));
        root.querySelector('.cc-panel-menu')?.remove();
      } catch {
        control.textContent = 'Could not copy';
      }
    }
  };
}
