import { crewIcon, crewRoleIcons, html } from './crew-icons.mjs';
import { crewGroups, crewPresets } from './crew-model.mjs';
import { checkedCrewLibrary, crewLabelLimit, defaultCrewLibrary, orderedCrewStages, replaceCrewRole } from './crew-library.mjs';

const defaults = defaultCrewLibrary();
const narrow = () => matchMedia('(width < 960px)').matches;
const option = (id, label, selected) => '<option value="' + id + '"' + (id === selected ? ' selected' : '') + '>' + html(label) + '</option>';
const button = (action, label, style = 'cc-button cc-secondary', attributes = '') =>
  '<button type="button" class="' + style + '" data-edit="' + action + '" ' + attributes + '>' + label + '</button>';

export function openCrewEditor(root, { mode, library, draft, onSave, onClose }) {
  const rolesMode = mode === 'roles';
  const kind = rolesMode ? 'role' : 'stage';
  const title = rolesMode ? 'Roles' : 'Stages';
  const copy = structuredClone(library);
  const draftCopy = structuredClone(draft);
  const original = JSON.stringify(copy);
  const items = () => copy[mode];
  const builtin = (id) => defaults[mode].find((entry) => entry.id === id);
  const role = (id) => copy.roles.find((entry) => entry.id === id) ?? { label: 'You', icon: 'user' };
  const roleTag = (id) => crewIcon(role(id).icon, 12) + html(role(id).label);
  const selected = () => items().find(({ id }) => id === current);
  const dirty = () => JSON.stringify(copy) !== original;
  let current = items()[0].id;
  let showForm = false;
  let iconList = false;
  let question = '';
  let error = '';
  let dragged;
  let saving = false;

  root.innerHTML = '<header class="cc-dialog-header cc-edit-header">'
    + button('back', crewIcon('back'), 'cc-icon-button', 'aria-label="Back to New crew run" title="Back (Esc)"')
    + '<h2 id="crew-edit-title">' + title + '</h2></header>'
    + '<div class="cc-edit-body"><nav class="cc-edit-side" aria-label="' + title + '">'
    + '<div class="cc-edit-list"></div><div class="cc-edit-add">'
    + button('new', crewIcon('plus') + 'New ' + kind) + '</div></nav><section class="cc-edit-fields" aria-label="' + title + ' editor"></section></div>'
    + '<footer class="cc-edit-footer"><div class="cc-edit-summary" role="status"></div>'
    + button('cancel', 'Cancel') + button('save', 'Save', 'cc-button cc-primary') + '</footer>';
  const list = root.querySelector('.cc-edit-list');
  const fields = root.querySelector('.cc-edit-fields');
  const summary = root.querySelector('.cc-edit-summary');

  function changeCount() {
    const changes = items().filter((entry) => {
      const previous = library[mode].find(({ id }) => id === entry.id);
      return !previous || Object.keys(entry).some((key) => entry[key] !== previous[key]);
    }).length + library[mode].filter(({ id }) => !items().some((entry) => entry.id === id)).length;
    return changes || Number(dirty());
  }

  function nameError(entry) {
    const name = entry.label.trim().toLowerCase();
    if (!name) return 'Enter a name.';
    return items().some(({ id, label }) => id !== entry.id && label.trim().toLowerCase() === name)
      ? 'This name is already in use.' : '';
  }

  function updateStatus() {
    const changes = changeCount();
    const message = saving ? 'Saving…' : error || (changes ? changes + ' unsaved ' + (changes === 1 ? 'change' : 'changes') : 'No unsaved changes');
    summary.innerHTML = '<span' + (error ? ' class="cc-edit-error"' : '') + '>' + html(message) + '</span>'
      + '<small>Applies to new crews. Running crews keep their ' + mode + '.</small>';
    const validation = fields.querySelector('.cc-edit-name-error');
    if (validation) {
      validation.textContent = nameError(selected());
      validation.hidden = !validation.textContent;
      fields.querySelector('[data-field="label"]').setAttribute('aria-invalid', String(!validation.hidden));
    }
    root.querySelector('[data-edit="save"]').disabled = saving || !changes || items().some(nameError) || Boolean(question);
    root.querySelector('[data-edit="cancel"]').disabled = saving;
    root.querySelector('[data-edit="back"]').disabled = saving;
    root.querySelector('[data-edit="new"]').disabled = saving;
    list.inert = saving;
    fields.inert = saving;
  }

  const defaultsFor = (id) => copy.stages.filter((stage) => stage.role === id);
  function row(entry) {
    const built = builtin(entry.id);
    const pinned = entry.id === 'acceptance';
    const currentRow = entry.id === current ? ' aria-current="true"' : '';
    const icon = rolesMode ? '<span class="cc-edit-tile">' + crewIcon(entry.icon) + '</span>'
      : '<span class="cc-edit-grip"' + (pinned ? '' : ' draggable="true" data-drag="' + entry.id + '"')
        + '>' + crewIcon(pinned ? 'lock' : 'grip') + '</span>';
    const changed = built && (Object.keys(built).some((key) => built[key] !== entry[key])
      || Boolean(entry.shared) !== Boolean(built.shared)
      || (entry.sharedRules ?? '') !== (built.sharedRules ?? ''));
    const stageNames = defaultsFor(entry.id).map(({ label }) => label).join(', ');
    const sharedMeta = entry.shared ? 'Shared resource' : '';
    const meta = rolesMode ? html([sharedMeta, stageNames].filter(Boolean).join(' · ') || 'Not used in any stage') : roleTag(entry.role);
    return '<li data-row="' + entry.id + '">' + button('select', icon + '<span class="cc-edit-row-copy"><strong>'
      + html(entry.label || 'Untitled ' + kind) + '</strong><small>' + meta
      + (changed ? ' <em>· edited</em>' : !rolesMode && !built ? ' · custom' : '') + '</small></span>',
    'cc-edit-row' + (rolesMode ? '' : ' cc-edit-stage-row'), 'data-id="' + entry.id + '"' + currentRow) + '</li>';
  }

  function drawList() {
    const group = (label, rows, id = '') => rows.length ? '<div class="cc-edit-group"' + (id ? ' data-group="' + id + '"' : '') + '>'
      + '<h3>' + label + '</h3><ul>' + rows.map(row).join('') + '</ul></div>' : '';
    list.innerHTML = rolesMode
      ? group('Built-in', items().filter((entry) => builtin(entry.id) && !entry.shared))
        + group('Custom', items().filter((entry) => !builtin(entry.id) && !entry.shared))
        + group('Shared resources', items().filter((entry) => entry.shared === true))
      : crewGroups.map(({ id, label }) => '<div class="cc-edit-group" data-group="' + id + '"><h3>' + label + '</h3><ul>'
        + items().filter(({ group }) => group === id).map(row).join('') + '</ul></div>').join('')
        + '<p class="cc-edit-reorder">Drag stages to reorder, or use Alt+↑ and Alt+↓.</p>';
  }

  function references(entry) {
    const stageAssignments = (config) => copy.stages.filter(({ id }) =>
      rolesMode ? config.assignments[id] === entry.id : Object.hasOwn(config.assignments, id));
    const sharedUsage = (config) => rolesMode && (config.enabledRoles?.includes(entry.id) || config.sharedRoles?.includes(entry.id));
    return {
      defaults: rolesMode ? defaultsFor(entry.id) : [],
      presets: copy.presets.map((preset) => ({
        label: preset.label,
        stages: stageAssignments(preset),
        shared: sharedUsage(preset),
      })).filter(({ stages, shared }) => stages.length || shared),
      draft: stageAssignments(draftCopy),
      draftShared: sharedUsage(draftCopy),
    };
  }

  function confirmMarkup(entry) {
    if (!question) return '';
    let details = '<p>Discard all unsaved edits?</p>';
    let actionLabel = 'Discard changes';
    if (question === 'delete') {
      const affected = references(entry);
      const labels = (stages) => html(stages.map(({ label }) => label).join(', '));
      actionLabel = 'Delete ' + kind;
      details = '<p>Delete <strong>' + html(entry.label) + '</strong> when you save?</p>'
        + (affected.defaults.length ? '<p>Stage defaults · ' + labels(affected.defaults) + '</p>' : '')
        + (affected.presets.length ? '<ul>' + affected.presets.map(({ label, stages, shared }) =>
          '<li>Preset ' + html(label) + ' · ' + ([stages.length ? labels(stages) : '', shared ? 'Shared role' : ''].filter(Boolean).join(', ')) + '</li>').join('') + '</ul>' : '')
        + (affected.draft.length || affected.draftShared ? '<p>Open launch draft · '
          + [affected.draft.length ? labels(affected.draft) : '', affected.draftShared ? 'Shared role' : ''].filter(Boolean).join(', ') + '</p>' : '');
      if (rolesMode && (affected.defaults.length || affected.presets.some(({ stages }) => stages.length) || affected.draft.length)) {
        details += '<label class="cc-field" for="crew-replacement">Replacement role</label>'
          + '<select class="cc-input" id="crew-replacement"><option value="">Choose a role</option>'
          + copy.roles.filter(({ id }) => id !== entry.id).map(({ id, label }) => option(id, label)).join('') + '</select>';
      }
    }
    return '<div class="cc-edit-confirm" role="group" aria-label="' + (question === 'delete' ? 'Confirm deletion' : 'Discard edits') + '">'
      + details + '<div>' + button('keep', question === 'delete' ? 'Keep ' + kind : 'Keep editing')
      + button('confirm', actionLabel, 'cc-button cc-danger', details.includes('id="crew-replacement"') ? 'disabled' : '') + '</div></div>';
  }

  function drawFields() {
    const entry = selected();
    const pinned = entry.id === 'acceptance';
    const built = builtin(entry.id);
    const name = '<div class="cc-field cc-edit-name"><label for="crew-edit-name">Name</label>'
      + '<input class="cc-input" id="crew-edit-name" data-field="label" maxlength="' + crewLabelLimit + '"'
      + ' value="' + html(entry.label) + '" aria-describedby="crew-edit-name-error">'
      + '<small class="cc-edit-name-error cc-edit-error" id="crew-edit-name-error" hidden></small></div>';
    const iconName = crewRoleIcons.find(({ id }) => id === entry.icon)?.label;
    const icon = '<div class="cc-field cc-edit-icon"><span>Icon</span>'
      + button('icons', crewIcon(entry.icon, 20) + crewIcon('down'), 'cc-button cc-secondary cc-edit-icon-toggle',
        'aria-label="Icon: ' + html(iconName) + '" aria-expanded="' + iconList + '" aria-controls="crew-icon-grid"')
      + '<div class="cc-edit-icon-grid" id="crew-icon-grid" role="group" aria-label="Role icons"' + (iconList ? '' : ' hidden') + '>'
      + crewRoleIcons.map(({ id, label }) => button('icon', crewIcon(id, 20), 'cc-edit-icon-option',
        'data-id="' + id + '" aria-label="' + html(label) + '" title="' + html(label) + '" aria-pressed="' + (entry.icon === id) + '"')).join('') + '</div></div>';
    const stageFields = '<div class="cc-edit-row-fields"><div class="cc-field">'
      + '<label for="crew-edit-role">Done by</label><div class="cc-edit-select">' + crewIcon(role(entry.role).icon)
      + '<select class="cc-input" id="crew-edit-role" data-field="role"' + (pinned ? ' disabled' : '') + '>'
      + (pinned ? option('user', 'You', 'user') : copy.roles.map(({ id, label }) => option(id, label, entry.role)).join(''))
      + '</select>' + crewIcon('down') + '</div></div><div class="cc-field"><label for="crew-edit-group">Runs</label><div class="cc-edit-select">'
      + '<select class="cc-input" id="crew-edit-group" data-field="group" aria-describedby="crew-edit-group-hint"' + (pinned ? ' disabled' : '') + '>'
      + crewGroups.map(({ id, label }) => option(id, label, entry.group)).join('') + '</select>' + crewIcon('down') + '</div>'
      + '<small id="crew-edit-group-hint">' + (pinned ? 'Acceptance is always last.' : 'Without subfeatures all stages run once, top to bottom.')
      + '</small></div></div>';
    const presets = [...crewPresets.filter(({ stages }) => stages.includes(entry.id)).map(({ label }) => label),
      ...references(entry).presets.map(({ label }) => label)];
    const used = rolesMode ? defaultsFor(entry.id).map(({ label }) => label) : presets;
    const usage = used.length ? (rolesMode ? 'Used in' : 'In presets') + used.map((label) => '<span>' + html(label) + '</span>').join('')
      : rolesMode ? 'Not used in any stage' : 'Turn this stage on in the launch window.';
    const isSharedRole = rolesMode && entry.shared === true;
    const sharedField = rolesMode
      ? '<label class="cc-toggle-row cc-edit-shared"><input type="checkbox" class="cc-switch" data-field="shared"' + (entry.shared ? ' checked' : '')
        + '><span>Shared resource / on-demand role<small>One chat shared across the whole run. Appears in the Shared resources block in Team without needing a stage.</small></span></label>'
      : '';
    const sharedRulesText = entry.sharedRules ?? '';
    const sharedRulesField = isSharedRole
      ? '<div class="cc-edit-prompt cc-edit-prompt-pair"><div><label for="crew-edit-shared-rules">Rules for other agents</label>'
        + '<small>How coordinators and stage executors should work with this resource</small></div>'
        + '<textarea class="cc-input" id="crew-edit-shared-rules" data-field="sharedRules" placeholder="Example: Request a slot from this resource via the coordinator before using the stand, run commands within your slot, and release it when done."></textarea>'
        + '<div><small>Sent automatically to all coordinators and stage executors (including after compaction).</small>'
        + '<small class="cc-edit-count" data-count="sharedRules">' + sharedRulesText.length + ' characters</small></div></div>'
      : '';
    const promptLabel = isSharedRole ? 'Resource owner prompt' : 'Prompt';
    const promptHint = isSharedRole ? 'How this resource owner handles requests and maintains the resource'
      : rolesMode ? 'Who this agent is and how it works'
      : pinned ? 'What the coordinator presents before acceptance' : 'What to do at this stage and what result to give';
    const promptFoot = isSharedRole ? 'Sent only to this resource owner’s chat when it starts.'
      : rolesMode ? 'The agent receives the role prompt first, then the stage prompt.'
      : pinned ? 'The coordinator uses this prompt for your acceptance checklist.' : 'The agent receives this after the role prompt.';
    fields.innerHTML = button('list', crewIcon('back') + title, 'cc-text-button cc-edit-show-list')
      + (rolesMode ? '<div class="cc-edit-row-fields cc-edit-role-fields">' + icon + name + '</div>' + sharedField : name + stageFields)
      + sharedRulesField
      + '<div class="cc-edit-prompt' + (isSharedRole ? ' cc-edit-prompt-pair' : '') + '"><div><label for="crew-edit-prompt">' + promptLabel + '</label><small>' + promptHint + '</small></div>'
      + '<textarea class="cc-input" id="crew-edit-prompt" data-field="prompt"></textarea>'
      + '<div><small>' + promptFoot + '</small><small class="cc-edit-count" data-count="prompt">' + entry.prompt.length + ' characters</small></div></div>'
      + '<div class="cc-edit-actions"><div class="cc-edit-used">' + usage + '</div>'
      + (pinned ? '' : button('duplicate', 'Duplicate'))
      + (built ? button('reset', 'Reset to default') : button('delete', 'Delete ' + kind, 'cc-button cc-danger')) + '</div>'
      + confirmMarkup(entry);
    fields.querySelector('[data-field="prompt"]').value = entry.prompt;
    if (isSharedRole) fields.querySelector('[data-field="sharedRules"]').value = sharedRulesText;
  }

  function draw() {
    root.dataset.editView = showForm ? 'form' : 'list';
    drawList();
    drawFields();
    updateStatus();
  }

  function openQuestion(value) {
    iconList = false;
    question = value;
    showForm = true;
    draw();
    fields.querySelector('[data-edit="keep"]')?.focus();
  }

  function escape() {
    if (saving) return;
    if (iconList || question) {
      const action = iconList ? 'icons' : question === 'delete' ? 'delete' : 'cancel';
      iconList = false;
      question = '';
      draw();
      root.querySelector('[data-edit="' + action + '"]')?.focus();
    } else if (dirty()) openQuestion('discard');
    else onClose();
  }

  function add(entry) {
    const base = entry ? entry.label : 'New ' + kind;
    let count = 0;
    let label;
    do {
      const suffix = entry ? ' copy' + (count ? ' ' + (count + 1) : '') : count ? ' ' + (count + 1) : '';
      label = base.trim().slice(0, crewLabelLimit - suffix.length) + suffix;
      count++;
    } while (items().some((item) => item.label.trim().toLowerCase() === label.toLowerCase()));
    current = kind + '-' + crypto.randomUUID();
    const initial = rolesMode ? { icon: 'sparkle' } : { role: 'developer', group: 'each' };
    items().push({ ...initial, prompt: '', ...entry, id: current, label });
    if (!rolesMode) copy.stages = orderedCrewStages(copy.stages);
    showForm = true;
    draw();
    fields.querySelector('[data-field="label"]').select();
  }

  function move(id, group, target, after = false) {
    const stage = copy.stages.find((entry) => entry.id === id);
    if (!stage || id === 'acceptance' || id === target) return;
    const order = copy.stages.filter((entry) => entry.id !== id);
    const index = order.findIndex((entry) => entry.id === target);
    stage.group = group;
    if (index === -1) order.push(stage);
    else order.splice(index + Number(after && target !== 'acceptance'), 0, stage);
    copy.stages = orderedCrewStages(order);
  }

  root.oninput = ({ target }) => {
    if (target.id === 'crew-replacement') {
      fields.querySelector('[data-edit="confirm"]').disabled = !target.value;
      return;
    }
    const key = target.dataset.field;
    if (!['label', 'prompt', 'sharedRules'].includes(key)) return;
    if (key === 'sharedRules') {
      if (target.value) selected().sharedRules = target.value;
      else delete selected().sharedRules;
    } else selected()[key] = target.value;
    if (key === 'label') drawList();
    else {
      const counter = fields.querySelector('.cc-edit-count[data-count="' + key + '"]');
      if (counter) counter.textContent = target.value.length + ' characters';
    }
    error = '';
    updateStatus();
  };
  root.onchange = ({ target }) => {
    const key = target.dataset.field;
    if (key === 'role') selected().role = target.value;
    else if (key === 'group') move(current, target.value);
    else if (key === 'shared') {
      if (target.checked) selected().shared = true;
      else delete selected().shared;
    } else return;
    error = '';
    draw();
    fields.querySelector('[data-field="' + key + '"]')?.focus();
  };

  root.onclick = async ({ target }) => {
    const control = target.closest('[data-edit]');
    if (!control || saving) return;
    const { edit, id } = control.dataset;
    const entry = selected();
    error = '';
    if (edit === 'back' || edit === 'cancel') {
      if (dirty()) openQuestion('discard');
      else onClose();
      return;
    }
    if (edit === 'new' || edit === 'duplicate') {
      iconList = false;
      question = '';
      add(edit === 'duplicate' ? entry : undefined);
      return;
    }
    if (edit === 'delete') { openQuestion('delete'); return; }
    if (edit === 'confirm') {
      if (question === 'discard') { onClose(); return; }
      if (rolesMode) {
        const picker = fields.querySelector('#crew-replacement');
        if (picker && !picker.value) return;
        replaceCrewRole(copy, draftCopy, current, picker?.value ?? copy.roles.find(({ id }) => id !== current).id);
      } else {
        for (const config of [draftCopy, ...copy.presets]) delete config.assignments[current];
        copy.stages = copy.stages.filter(({ id }) => id !== current);
      }
      current = items()[0].id;
      showForm = false;
    }
    if (edit === 'save') {
      try {
        checkedCrewLibrary(copy);
        saving = true;
        updateStatus();
        await onSave(copy, draftCopy);
      } catch (failure) {
        error = String(failure?.message || 'Could not save Crew changes.');
        saving = false;
        updateStatus();
      }
      return;
    }
    if (edit === 'select') { current = id; showForm = true; }
    if (edit === 'list') showForm = false;
    if (edit === 'reset') {
      const originalEntry = builtin(current);
      if (rolesMode) {
        delete entry.shared;
        delete entry.sharedRules;
      }
      if (!rolesMode && current !== 'acceptance') {
        const inGroup = defaults.stages.filter(({ group, id }) => group === originalEntry.group && id !== 'acceptance');
        const firstAfter = inGroup.slice(inGroup.indexOf(originalEntry) + 1)
          .find(({ id }) => copy.stages.some((stage) => stage.id === id && stage.group === originalEntry.group));
        const closestBefore = inGroup.slice(0, inGroup.indexOf(originalEntry)).reverse()
          .find(({ id }) => copy.stages.some((stage) => stage.id === id && stage.group === originalEntry.group));
        move(current, originalEntry.group, firstAfter?.id ?? closestBefore?.id, !firstAfter);
      }
      Object.assign(entry, originalEntry);
    }
    if (edit === 'icon') entry.icon = id;
    question = '';
    iconList = edit === 'icons' && !iconList;
    draw();
    if (iconList) fields.querySelector('[aria-pressed="true"]')?.focus();
    else if (edit === 'icons' || edit === 'icon') fields.querySelector('[data-edit="icons"]')?.focus();
    else if (edit === 'select') {
      (narrow() ? fields.querySelector('[data-field="label"]') : list.querySelector('[aria-current="true"]'))?.focus();
    } else if (edit === 'list' || edit === 'confirm') list.querySelector('[aria-current="true"]')?.focus();
    else if (edit === 'keep' || edit === 'reset') fields.querySelector('[data-field="label"]')?.focus();
  };

  root.onkeydown = (event) => {
    const control = event.target.closest('[data-edit]');
    if (!control) return;
    if (iconList && control.dataset.edit === 'icon') {
      const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -6, ArrowDown: 6 }[event.key];
      if (!offset) return;
      event.preventDefault();
      const icons = [...fields.querySelectorAll('[data-edit="icon"]')];
      icons[(icons.indexOf(control) + offset + icons.length) % icons.length].focus();
    } else if (!rolesMode && event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key) && control.dataset.edit === 'select') {
      event.preventDefault();
      const stage = items().find(({ id }) => id === control.dataset.id);
      const group = items().filter(({ group, id }) => group === stage.group && id !== 'acceptance');
      const down = event.key === 'ArrowDown';
      const neighbor = group[group.indexOf(stage) + (down ? 1 : -1)];
      if (!group.includes(stage) || !neighbor) return;
      move(stage.id, stage.group, neighbor.id, down);
      current = stage.id;
      draw();
      list.querySelector('[aria-current="true"]').focus();
    }
  };
  list.ondragstart = (event) => {
    dragged = event.target.closest('[data-drag]')?.dataset.drag;
    if (dragged) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragged);
    }
  };
  list.ondragover = (event) => {
    if (dragged && event.target.closest('[data-group]')) event.preventDefault();
  };
  list.ondrop = (event) => {
    const group = event.target.closest('[data-group]');
    if (!group || !dragged) return;
    event.preventDefault();
    const row = event.target.closest('[data-row]');
    const rect = row?.getBoundingClientRect();
    const after = rect && event.clientY > rect.top + rect.height / 2;
    move(dragged, group.dataset.group, row?.dataset.row, after);
    current = dragged;
    dragged = undefined;
    draw();
    list.querySelector('[aria-current="true"]').focus();
  };
  list.ondragend = () => { dragged = undefined; };
  draw();
  root.querySelector('[data-edit="back"]').focus();
  return { escape };
}
