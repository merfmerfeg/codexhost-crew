import { crewAttachmentBytes, crewAttachmentChunk, crewAttachmentLimit, crewGroups, crewPresets, checkedCrewPlan, defaultMaxIterations } from './crew-model.mjs';
import { crewHarnessIcon, crewIcon, crewLevel, crewMeter, html } from './crew-icons.mjs';
import { openCrewEditor } from './crew-editor.mjs';
import { crewConfiguration, crewPresetNameKey, defaultCrewLibrary } from './crew-library.mjs';

const presetKey = 'crew.custom-presets';
const lastRunKey = 'crew.last-plan';
const coordinatorRoleId = '_coordinator';
const composerSelector = '[data-cx-region="conversation"] [data-composer-card]';
const contextualTask = 'Use the discussion in this chat to propose the Crew task.';
const getStored = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const setStored = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Read-only browser storage. */ }
};
const button = (className, action, content, attributes = '') =>
  '<button type="button" class="' + className + '" data-do="' + action + '" ' + attributes + '>' + content + '</button>';
const check = (action, id, checked, name, disabled = false) => '<input type="checkbox" class="cc-check" data-do="' + action + '" data-id="' + id
  + '" aria-label="' + html(name) + '"' + (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '>';

export function activateLauncher(api, afterLaunch) {
  const dialog = document.createElement('dialog');
  dialog.className = 'crew-dialog crew-surface';
  dialog.setAttribute('aria-labelledby', 'crew-launch-title');
  dialog.innerHTML = `<form class="cc-form">
    <header class="cc-dialog-header">
      <div class="cc-launch-heading"><h2 id="crew-launch-title">New crew run<small class="cc-narrow-heading"></small></h2>
        <p class="cc-workdir">Working directory <code></code></p></div>
      ${button('cc-icon-button', 'close', crewIcon('close'), 'aria-label="Close"')}</header>
    <nav class="cc-tabs" aria-label="Launch settings">${['Task', 'Stages', 'Team'].map((label) =>
      button('cc-tab', 'tab', label, 'data-tab="' + label.toLowerCase() + '"')).join('')}</nav>
    <div class="cc-dialog-body" data-tab="task">
      <section class="cc-column" data-column="task">
        <h3>Task</h3>
        <div class="cc-field cc-task-description"><label for="crew-description">What should the crew do?</label>
          <textarea class="cc-input cc-description" id="crew-description" name="description" maxlength="8000" required></textarea>
          <div class="cc-attachments">${button('cc-text-button', 'attach', crewIcon('attach') + 'Attach')}<span class="cc-files"></span></div>
          <small class="cc-attachment-note" role="status" hidden></small>
          <input type="file" class="cc-file-input" multiple hidden></div>
        <div class="cc-iterations">
          <label>Max iterations <input class="cc-input" type="number" name="maxIterations" min="1" max="${Number.MAX_SAFE_INTEGER}" step="1" required aria-describedby="crew-iteration-hint"></label>
          <label><input type="checkbox" class="cc-check" name="unlimited">As many as needed</label>
          <small id="crew-iteration-hint"></small>
        </div>
        <label class="cc-toggle-row"><input type="checkbox" class="cc-switch" name="split"><span>Split into subfeatures
          <small class="cc-split-hint"></small></span></label>
        <label class="cc-toggle-row cc-parallel" hidden><input type="checkbox" class="cc-switch" name="parallel"><span>Run subfeatures in parallel when possible
          <small>The main architect checks dependencies and decides which can run together.</small></span></label>
        <div class="cc-subfeatures"></div>
      </section>
      <section class="cc-column cc-stages" data-column="stages"></section>
      <section class="cc-column cc-team" data-column="team"></section>
    </div>
    <footer class="cc-dialog-footer">
      <div class="cc-summary" aria-live="polite"></div>
      ${button('cc-button cc-secondary', 'save-preset', 'Save as preset')}
      <span class="cc-shortcut">Ctrl+Enter</span>
      ${button('cc-button cc-secondary', 'close', 'Cancel')}
      <button type="submit" class="cc-button cc-primary">Launch crew</button>
    </footer>
  </form><section class="cc-editor" hidden></section>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const directoryLabel = dialog.querySelector('.cc-workdir code');
  const editorRoot = dialog.querySelector('.cc-editor');
  const body = dialog.querySelector('.cc-dialog-body');
  const taskField = form.elements.namedItem('description');
  const iterationsField = form.elements.namedItem('maxIterations');
  const unlimitedField = form.elements.namedItem('unlimited');
  const iterationHint = dialog.querySelector('#crew-iteration-hint');
  const splitField = form.elements.namedItem('split');
  const parallelField = form.elements.namedItem('parallel');
  const subfeatures = dialog.querySelector('.cc-subfeatures');
  const stageColumn = dialog.querySelector('.cc-stages');
  const teamColumn = dialog.querySelector('.cc-team');
  const submit = dialog.querySelector('[type="submit"]');
  const fileInput = dialog.querySelector('input[type="file"]');
  const sidebarButton = document.createElement('button');
  sidebarButton.type = 'button';
  sidebarButton.className = 'crew-entry cc-new-crew';
  sidebarButton.innerHTML = crewIcon('crew') + '<span>New crew</span>';
  const composerButton = document.createElement('button');
  composerButton.type = 'button';
  composerButton.className = 'crew-entry cc-composer-crew';
  composerButton.innerHTML = crewIcon('crew') + 'Crew';
  for (const entry of [sidebarButton, composerButton]) entry.setAttribute('aria-haspopup', 'dialog');

  let sidebarSlot;
  let composerSlot;
  let frame;
  let workspace;
  let coordinatorThread;
  let assignments;
  let sharedRoles = new Set();
  let team;
  let coordinatorChoice = null;
  let composerSelection = null;
  let coordinatorTouched = false;
  let pieces;
  let attachments;
  let preset;
  let library = defaultCrewLibrary();
  let libraryReady = false;
  let libraryProblem = '';
  let libraryRequest;
  let editor;
  let openRole;
  let menu;
  let providerIds = [];
  let providerInfo = new Map();
  let modelRequests = new Map();
  let providerScan;
  let previous = {};
  let status = '';
  let pending = false;
  let attempt;
  let dragIndex;
  let catalogRequest;
  let readingFiles;
  let attachmentNotice = '';
  let draftFileNotice = '';

  function localWorkspace() {
    const active = api.session.getActive();
    return active && !active.isRemote ? active.cwd : null;
  }

  function activeCoordinator() {
    const active = api.session.getActive();
    return active && !active.isBlank && !active.isRemote ? active.id : undefined;
  }

  function syncEntries() {
    const sidebar = document.querySelector('[data-cx-region="sidebar"]');
    const newThread = sidebar?.querySelector('[class*="_newSessionRow"]');
    if (sidebarSlot?.container.parentElement !== sidebar || !sidebarSlot?.container.isConnected) {
      sidebarSlot?.dispose();
      sidebarSlot = sidebar ? api.dom.mount(sidebar, 'prepend') : null;
      if (sidebarSlot) {
        sidebarSlot.container.classList.add('cc-sidebar-mount');
        if (newThread?.parentElement === sidebar) newThread.after(sidebarSlot.container);
        sidebarSlot.container.append(sidebarButton);
      }
    }
    const toolbar = document.querySelector('[data-cx-region="conversation"] [data-composer-tools]');
    if (composerSlot?.container.parentElement !== toolbar || !composerSlot?.container.isConnected) {
      composerSlot?.dispose();
      composerSlot = toolbar ? api.dom.mount(toolbar, 'prepend') : null;
      if (composerSlot) {
        composerSlot.container.classList.add('cc-composer-mount');
        composerSlot.container.append(composerButton);
      }
    }
  }

  function refreshContext() {
    const usable = Boolean(localWorkspace());
    for (const entry of [sidebarButton, composerButton]) {
      entry.disabled = !usable;
    }
    const unavailable = 'Open a project to launch a crew';
    sidebarButton.title = usable ? 'Launch a crew in a new chat' : unavailable;
    composerButton.title = usable ? 'Launch a crew · Ctrl+Shift+L' : unavailable;
    syncEntries();
  }
  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(() => { frame = undefined; syncEntries(); });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const stopWatching = api.session.onChange(refreshContext);
  refreshContext();

  const providerPresentation = (id) => api.harnesses?.describe?.(id);
  const providerName = (id, presentation = providerPresentation(id)) => presentation?.name ?? (id === 'codex' ? 'Codex' : id);
  function providerLabel(id, showId = false) {
    const presentation = providerPresentation(id) ?? {};
    const glyph = crewHarnessIcon(presentation, location.href);
    return '<span class="cc-provider-label"><span class="cc-provider-icon" aria-hidden="true">' + glyph + '</span><span>'
      + html(providerName(id, presentation)) + (showId ? '<small>' + html(id) + '</small>' : '') + '</span></span>';
  }
  const availableProvider = (id) => {
    const info = providerInfo.get(id);
    return info?.ready && info.models.length ? info : undefined;
  };
  const modelFor = (choice) => availableProvider(choice?.harness)?.models.find(({ id }) => id === choice?.model);
  const seq = () => library.stages.filter(({ id }) => Object.hasOwn(assignments, id));
  const isSharedRole = (id) => library.roles.find((entry) => entry.id === id)?.shared === true;
  const assignedToStage = (role) => Object.values(assignments).includes(role);
  const needed = (role) => role === coordinatorRoleId
    || assignedToStage(role)
    || (role === 'architect' && splitField.checked && parallelField.checked)
    || (isSharedRole(role) && sharedRoles.has(role));
  const activeRoles = () => library.roles.map(({ id }) => id).filter(needed);
  const preferredOpenRole = () => needed('developer') ? 'developer' : activeRoles()[0];
  const roleTag = (id) => {
    const role = library.roles.find((entry) => entry.id === id);
    const label = html(role?.label ?? 'You');
    return crewIcon(role?.icon ?? 'user', 12) + '<span title="' + label + '">' + label + '</span>';
  };
  const editButton = (mode) => button('cc-text-button cc-library-edit', 'edit-' + mode, crewIcon('edit') + 'Edit ' + mode,
    libraryReady ? '' : 'disabled');
  const levelContent = (model, level) => model?.thinking.length
    ? crewMeter(model.thinking, level) + html(crewLevel(level) || 'Default') : 'No levels';
  function defaultChoice(harness) {
    const provider = availableProvider(harness);
    const model = provider?.models.find(({ id }) => id === provider.defaultModel) ?? provider?.models[0];
    if (!model) return null;
    return { harness, model: model.id, thinking: model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '' };
  }

  function setIterations(limit) {
    unlimitedField.checked = limit === null;
    iterationsField.disabled = unlimitedField.checked;
    iterationsField.value = limit ?? defaultMaxIterations;
  }

  function updateSummary() {
    const count = pieces.filter((part) => part.trim()).length;
    dialog.querySelector('.cc-narrow-heading').textContent =
      splitField.checked && count ? count + ' subfeatures' : '';
    dialog.querySelector('.cc-split-hint').textContent = 'Each subfeature gets its own coordinator. Leave the list empty to request a split'
      + (Object.hasOwn(assignments, 'research') ? ' after research.' : '.');
    const invalidLimit = !unlimitedField.checked && !iterationsField.validity.valid;
    iterationHint.textContent = invalidLimit ? 'Enter a whole number of 1 or more.'
      : unlimitedField.checked ? 'Crew repeats fixes and checks until they pass.'
      : (splitField.checked ? 'Each subfeature has its own limit. ' : '') + 'If checks still fail at the limit, Crew asks how to proceed.';
    const summary = dialog.querySelector('.cc-summary');
    summary.innerHTML = seq().length + ' stages · ' + activeRoles().length + ' roles'
      + (splitField.checked && count ? ' · ' + count + ' subfeatures' : '')
      + '<span>' + html(libraryProblem || status || (invalidLimit ? 'Check Max iterations in Task'
        : coordinatorThread ? 'Uses this chat as coordinator' : 'Opens a new thread')) + '</span>';
    submit.disabled = !libraryReady || pending || invalidLimit || readingFiles || (!coordinatorThread && !taskField.value.trim()) || !seq().length
      || (!coordinatorThread && !modelFor(coordinatorChoice))
      || library.roles.some(({ id }) => needed(id) && !modelFor(team[id]));
    form.querySelector('[data-do="save-preset"]').disabled = !libraryReady || pending || invalidLimit;
  }

  function drawTask() {
    parallelField.closest('label').hidden = !splitField.checked;
    parallelField.disabled = !splitField.checked;
    subfeatures.hidden = !splitField.checked;
    subfeatures.innerHTML = '<div class="cc-pieces">' + pieces.map((name, index) =>
      '<div class="cc-piece" data-piece="' + index + '">' + button('cc-grip', 'move-piece', crewIcon('grip'),
        'draggable="true" aria-label="Reorder subfeature ' + (index + 1) + '" data-index="' + index + '"')
      + '<span>' + (index + 1) + '</span><input class="cc-input" data-part="' + index + '" aria-label="Subfeature '
      + (index + 1) + '" maxlength="120" value="' + html(name) + '">'
      + button('cc-icon-button', 'remove-piece', crewIcon('close'), 'aria-label="Remove subfeature" data-index="' + index + '"') + '</div>').join('')
      + '</div>' + button('cc-text-button cc-add-piece', 'add-piece', crewIcon('plus') + 'Add subfeature');
  }

  function drawAttachments() {
    dialog.querySelector('.cc-files').innerHTML = attachments.map(({ name }, index) =>
      '<span class="cc-chip">' + crewIcon('file', 12) + '<span title="' + html(name) + '">' + html(name) + '</span>'
      + button('cc-icon-button', 'remove-file', crewIcon('close', 12),
        'aria-label="Remove ' + html(name) + '" data-index="' + index + '"') + '</span>').join('');
    const note = dialog.querySelector('.cc-attachment-note');
    note.textContent = [readingFiles ? 'Reading images from the chat…' : attachmentNotice, draftFileNotice].filter(Boolean).join(' ');
    note.hidden = !note.textContent;
  }

  function addAttachments(files) {
    let remaining = crewAttachmentBytes - attachments.reduce((size, { blob }) => size + blob.size, 0);
    let skipped = false;
    for (const file of files) {
      if (attachments.length >= crewAttachmentLimit || file.blob.size > remaining) {
        skipped = true;
        continue;
      }
      attachments.push({ ...file, id: crypto.randomUUID() });
      remaining -= file.blob.size;
    }
    return skipped ? 'Some files exceed the limit of 12 attachments or 32 MB total.' : '';
  }

  async function importDraftImages(composer) {
    // Host renders the original image Blob in the thumbnail. Document cards expose names only.
    const rail = composer?.querySelector('div[class$="_rail"]:has([class$="_imageItem"], div[title][class*="_card"])');
    if (!rail) return;
    draftFileNotice = rail.querySelector('div[title][class*="_card"]')
      ? 'Use Attach to add documents from the chat draft.' : '';
    const images = [...rail.querySelectorAll('button[class$="_thumbnail"] > img')];
    if (!images.length) { drawAttachments(); return; }
    const request = readingFiles = {};
    drawAttachments();
    updateSummary();
    const results = await Promise.allSettled(images.slice(0, crewAttachmentLimit).map(async (image, index) => {
      const source = image.getAttribute('src');
      if (!source?.startsWith('blob:' + location.origin + '/')) throw new Error('Image source is unavailable.');
      const response = await fetch(source);
      const blob = await response.blob();
      if (!response.ok || !blob.type.startsWith('image/')) throw new Error('Image data is unavailable.');
      const subtype = blob.type.slice(6).match(/^[a-z0-9]+/i)?.[0] ?? 'png';
      const name = image.alt.trim() || 'Image ' + (index + 1);
      return { name: /\.[a-z0-9]{1,12}$/i.test(name) ? name : name + '.' + (subtype === 'jpeg' ? 'jpg' : subtype), blob, fromDraft: true };
    }));
    if (readingFiles !== request || !dialog.open) return;
    const files = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
    const limitMessage = addAttachments(files);
    attachmentNotice = [
      limitMessage || (images.length > crewAttachmentLimit ? 'Only the first 12 images were imported.' : ''),
      files.length !== results.length ? 'Some chat images could not be read. Add them using Attach.' : '',
    ].filter(Boolean).join(' ');
    readingFiles = null;
    drawAttachments();
    updateSummary();
  }

  function flyout(items, search = false) {
    return '<div class="cc-flyout">' + (search ? '<input class="cc-input cc-search" type="search" placeholder="Search models" aria-label="Search models">' : '')
      + '<div class="cc-options">' + items + '</div></div>';
  }

  function drawStages() {
    const savedNames = new Set(library.presets.map(({ label }) => crewPresetNameKey(label)));
    const presetList = [...crewPresets.filter(({ label }) => !savedNames.has(crewPresetNameKey(label))), ...library.presets];
    const label = presetList.find(({ id }) => id === preset)?.label ?? 'Custom';
    const count = pieces.filter((name) => name.trim()).length;
    const stageRow = ({ id, role, label: stageLabel }) => {
      const enabled = Object.hasOwn(assignments, id);
      const assignee = assignments[id] ?? role;
      const shown = menu?.type === 'stage' && menu.id === id;
      const options = library.roles.map((entry) =>
        button('cc-option', 'pick-stage-role', roleTag(entry.id), 'data-id="' + id + '" data-value="' + entry.id + '"')).join('');
      return '<div class="cc-stage-row' + (enabled ? '' : ' cc-off') + '">' + check('stage', id, enabled, stageLabel)
        + '<span>' + html(stageLabel) + '</span><div class="cc-choice">' + (role === 'user' ? '<span class="cc-role-chip">' + roleTag('user') + '</span>'
          : button('cc-role-chip', 'stage-menu', roleTag(assignee) + crewIcon('down', 12),
            'aria-expanded="' + Boolean(shown) + '" data-id="' + id + '"' + (enabled ? '' : ' disabled')))
        + (shown ? flyout(options) : '') + '</div></div>';
    };
    stageColumn.innerHTML = '<div class="cc-field"><span>Preset</span><div class="cc-choice">'
      + button('cc-dropdown', 'preset-menu', '<span>' + html(label) + '<small>' + seq().length + ' stages · ' + activeRoles().length + ' roles</small></span>' + crewIcon('down'),
        'aria-label="Preset" aria-expanded="' + Boolean(menu?.type === 'preset') + '"')
      + (menu?.type === 'preset' ? flyout(presetList.map(({ id, label: title }) =>
        button('cc-option', 'preset', html(title), 'data-value="' + id + '"')).join('')) : '') + '</div></div>'
      + '<h3>Stages <small>' + seq().length + ' of ' + library.stages.length + editButton('stages') + '</small></h3>'
      + '<div class="cc-stage-list">'
      + (splitField.checked ? crewGroups.map(({ id, label: groupLabel }) => '<h4>' + groupLabel + '<small>'
        + (id === 'each' ? (count ? '× ' + count : 'to be planned') : 'once') + '</small></h4>'
        + library.stages.filter((stage) => stage.group === id).map(stageRow).join('')).join('') : library.stages.map(stageRow).join(''))
      + '</div><small class="cc-stage-hint">Stages run in this order. The role chip picks who does the stage.</small>';
  }

  function drawTeam() {
    const options = (role, type, items, search = false) => menu?.id === role && menu.type === type ? flyout(items, search) : '';
    const picker = (role, type, title, value, content, disabled = false) => '<div class="cc-field"><span>' + title
      + '</span><div class="cc-choice">' + button('cc-dropdown' + (type === 'model' ? ' cc-model-picker' : ''), 'team-menu',
        '<span>' + value + '</span>' + crewIcon('down'), 'aria-label="' + title + '" aria-expanded="'
        + Boolean(menu?.id === role && menu.type === type) + '" data-id="' + role + '" data-value="' + type + '"' + (disabled ? ' disabled' : ''))
      + options(role, type, content, type === 'model') + '</div></div>';
    const option = (type, role, id, label, meta = '', chosen = false) =>
      button('cc-option' + (meta ? ' cc-option-two' : '') + (chosen ? ' cc-selected' : ''), 'pick-team', label + (meta ? '<small>' + meta + '</small>' : ''),
        'data-id="' + role + '" data-type="' + type + '" data-value="' + html(id) + '"');
    const roleCard = ({ id, label, icon, shared, isCoordinator = false }) => {
      const chosen = isCoordinator || needed(id);
      const active = chosen && openRole === id;
      const choice = isCoordinator ? coordinatorChoice : team[id];
      const provider = availableProvider(choice?.harness);
      const model = modelFor(choice);
      const values = model?.thinking ?? [];
      const providerItems = providerIds.filter(availableProvider).map((key) =>
        option('provider', id, key, providerLabel(key, true), '', key === choice?.harness)).join('')
        || '<small class="cc-provider-empty" role="status">'
        + (providerScan || modelRequests.size ? 'Checking providers…' : 'No providers with available models.') + '</small>';
      const modelItems = provider?.models.map(({ id: key, label: title }) =>
        option('model', id, key, html(title), '<code>' + html(key) + '</code>', key === choice?.model)).join('') ?? '';
      const reasonItems = values.map((level) => option('reasoning', id, level, crewMeter(values, level)
        + html(crewLevel(level)), '', level === choice?.thinking)).join('');
      const checkboxDisabled = isCoordinator || (id === 'architect' && parallelField.checked) || (!chosen && !shared);
      return '<article class="cc-role' + (chosen ? '' : ' cc-off') + (active ? ' cc-role-open' : '') + '">'
        + '<div class="cc-role-top">' + (isCoordinator ? '' : check('role', id, chosen, label, checkboxDisabled))
        + button('cc-role-summary', 'role-open', '<span class="cc-role-title"><span class="cc-role-glyph">' + crewIcon(icon) + '</span><b>' + html(label) + '</b>'
          + (!chosen ? '<small>' + (shared ? 'On-demand · off' : 'Not needed · no stages') + '</small>'
            : !active && model ? '<small class="cc-reasoning">' + levelContent(model, choice.thinking) + '</small>' : '')
          + crewIcon(active ? 'up' : 'down') + '</span>'
          + (chosen && !active && choice ? '<span class="cc-role-model"><small>' + providerLabel(choice.harness) + '</small>'
            + html(model?.label ?? choice.model) + '</span>' : ''), 'data-id="' + id + '" aria-expanded="' + active + '"' + (chosen ? '' : ' disabled')) + '</div>'
        + (active && chosen ? '<div class="cc-role-editor">'
          + picker(id, 'provider', 'Provider', choice ? providerLabel(choice.harness) : 'Select provider', providerItems)
          + (previous[id] ? '<div class="cc-note">Provider changed. ' + button('cc-text-button', 'switch-back', 'Switch back', 'data-id="' + id + '"') + '</div>' : '')
          + picker(id, 'model', 'Model', model ? html(model.label) + '<code>' + html(model.id) + '</code>' : 'Select model', modelItems, !provider?.models.length)
          + picker(id, 'reasoning', 'Reasoning level', values.length ? '<span class="cc-reasoning">' + levelContent(model, choice.thinking) + '</span>' : 'Not supported', reasonItems, !values.length)
          + (values.length ? '<small>' + html(model.label) + ' has ' + values.length + ' levels'
            + (provider.defaultThinking ? ' · default is ' + html(crewLevel(provider.defaultThinking)) : '') + '</small>' : '') + '</div>' : '') + '</article>';
    };
    const roleRow = (entry) => roleCard(entry);
    const coordinatorBlock = '<section class="cc-coordinator-section">'
      + '<h4>Coordinator <small>' + (coordinatorThread ? 'subfeatures inherit this model' : 'main & subfeature coordinators') + '</small></h4>'
      + '<div class="cc-role-list">' + roleCard({ id: coordinatorRoleId, label: 'Coordinator', icon: 'crew', isCoordinator: true }) + '</div>'
      + '</section>';
    const stageRoles = library.roles.filter(({ shared }) => !shared);
    const sharedList = library.roles.filter(({ shared }) => shared === true);
    const enabledSharedCount = sharedList.filter(({ id }) => needed(id)).length;
    const sharedBlock = '<section class="cc-shared-section">'
      + '<h4>Shared on-demand roles <small>'
      + (sharedList.length ? enabledSharedCount + ' of ' + sharedList.length + ' enabled' : 'none yet') + '</small></h4>'
      + '<p class="cc-shared-note">'
      + (sharedList.length
        ? 'All coordinators automatically receive information about enabled shared roles and can call them directly. Stage executors are instructed to request shared resources through their coordinator.'
        : 'Mark a role as Shared on-demand in Edit roles to add it here. All coordinators automatically receive information about enabled shared roles and can call them directly.')
      + '</p>'
      + (sharedList.length ? '<div class="cc-role-list">' + sharedList.map(roleRow).join('') + '</div>' : '')
      + '</section>';
    teamColumn.innerHTML = '<h3>Team <small>' + activeRoles().length + ' of ' + library.roles.length + ' roles '
      + button('cc-text-button', 'last-run', 'Same as last run', getStored(lastRunKey, null) ? '' : 'disabled')
      + editButton('roles') + '</small></h3>'
      + coordinatorBlock
      + (stageRoles.length ? '<h4 class="cc-team-group">Stage roles</h4><div class="cc-role-list">' + stageRoles.map(roleRow).join('') + '</div>' : '')
      + sharedBlock;
  }

  function redraw() {
    if (openRole && !needed(openRole)) openRole = null;
    drawStages();
    drawTeam();
    updateSummary();
  }

  function applyPreset(id, explicit = false) {
    const builtIn = crewPresets.find((entry) => entry.id === id);
    const saved = library.presets.find((entry) => entry.id === id || (builtIn && crewPresetNameKey(entry.label) === crewPresetNameKey(builtIn.label)));
    const base = builtIn ?? crewPresets[1];
    assignments = saved?.assignments ? { ...saved.assignments }
      : Object.fromEntries(library.stages.filter((stage) => base.stages.includes(stage.id)).map((stage) => [stage.id, stage.role]));
    sharedRoles = new Set((saved?.enabledRoles ?? []).filter(isSharedRole));
    splitField.checked = saved?.split ?? base.split;
    parallelField.checked = splitField.checked && saved?.parallel === true;
    setIterations(saved?.maxIterations);
    team = saved?.team ? { ...saved.team } : (team ?? {});
    if (saved?.coordinator && (explicit || (!coordinatorThread && !composerSelection))) {
      coordinatorChoice = { ...saved.coordinator };
      if (explicit) coordinatorTouched = true;
    }
    preset = saved?.id ?? id;
    openRole = preferredOpenRole();
    drawTask();
  }

  function readComposerSelection(composer) {
    if (!composer) return null;
    const harnessButton = composer.querySelector('[data-toolbar-fixed="harness"]');
    const harnessHint = (harnessButton?.getAttribute('title') || harnessButton?.getAttribute('aria-label') || harnessButton?.textContent || '').trim();
    const modelHint = (composer.querySelector('[class*="_triggerLabel_"]')?.textContent || '').trim();
    const effortHint = (composer.querySelector('[class*="_triggerEffort_"]')?.textContent || '').trim();
    if (!harnessHint && !modelHint) return null;
    return { harnessHint, modelHint, effortHint };
  }

  function matchComposerHarness(hint, ids) {
    if (!hint) return null;
    const needle = hint.toLowerCase();
    for (const id of ids) {
      const name = providerName(id).toLowerCase();
      if (needle === id.toLowerCase() || needle === name) return id;
    }
    for (const id of ids) {
      const name = providerName(id).toLowerCase();
      if (needle.includes(name) || needle.includes(id.toLowerCase())) return id;
    }
    return null;
  }

  function resolveComposerChoice(selection, ids) {
    if (!selection) return null;
    const modelNeedle = selection.modelHint?.toLowerCase() ?? '';
    const effortNeedle = selection.effortHint?.toLowerCase() ?? '';
    const matchModel = (provider) => {
      if (!provider?.models?.length) return null;
      if (modelNeedle) {
        const exact = provider.models.find((m) => m.label.toLowerCase() === modelNeedle || m.id.toLowerCase() === modelNeedle);
        if (exact) return exact;
      }
      return provider.models.find((m) => m.id === provider.defaultModel) ?? provider.models[0];
    };
    let harness = matchComposerHarness(selection.harnessHint, ids);
    let provider = harness ? availableProvider(harness) : undefined;
    let model = provider ? matchModel(provider) : null;
    if (!model && modelNeedle) {
      for (const id of ids) {
        const candidate = availableProvider(id);
        const exact = candidate?.models.find((m) => m.label.toLowerCase() === modelNeedle || m.id.toLowerCase() === modelNeedle);
        if (exact) { harness = id; provider = candidate; model = exact; break; }
      }
    }
    if (!harness || !provider || !model) return null;
    let thinking = '';
    if (model.thinking.length) {
      const matchedEffort = effortNeedle
        ? model.thinking.find((level) => level.toLowerCase() === effortNeedle || crewLevel(level).toLowerCase() === effortNeedle)
        : null;
      thinking = matchedEffort ?? (model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '');
    }
    return { harness, model: model.id, thinking };
  }

  function loadModels(id) {
    if (providerInfo.has(id)) return providerInfo.get(id);
    if (modelRequests.has(id)) return modelRequests.get(id);
    const cache = providerInfo;
    const requests = modelRequests;
    const request = api.backend.invoke('crewModels', { workspace, harness: id }).then((info) => {
      cache.set(id, info);
      return info;
    }, () => null).finally(() => requests.delete(id));
    requests.set(id, request);
    return request;
  }

  function fillDefaults() {
    const codex = defaultChoice('codex');
    const alternate = defaultChoice('claude-code');
    const fallback = providerIds.map(defaultChoice).find(Boolean);
    if (!coordinatorChoice || !modelFor(coordinatorChoice)) {
      const choice = codex ?? alternate ?? fallback;
      if (choice) coordinatorChoice = { ...choice };
    }
    for (const { id } of library.roles) {
      if (!team[id] || !modelFor(team[id])) {
        const choice = (id === 'developer' || id === 'tester' ? codex ?? alternate : alternate ?? codex) ?? fallback;
        if (choice) team[id] = { ...choice };
      }
    }
  }

  async function loadCatalog(project) {
    const token = catalogRequest = {};
    const [ids, threadModel] = await Promise.all([
      api.backend.invoke('crewProviders', { workspace: project }).catch(() => []),
      coordinatorThread && !coordinatorTouched
        ? api.backend.invoke('crewThreadModel', { workspace: project, thread: coordinatorThread }).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (catalogRequest !== token) return;
    providerIds = ids;
    const composerHarness = !coordinatorThread && !coordinatorTouched ? matchComposerHarness(composerSelection?.harnessHint, ids) : null;
    const keys = [...new Set([
      'codex', 'claude-code',
      ...(threadModel?.harness ? [threadModel.harness] : []),
      ...(composerHarness ? [composerHarness] : []),
      ...(coordinatorChoice?.harness ? [coordinatorChoice.harness] : []),
      ...Object.values(team).map((choice) => choice.harness),
    ])];
    await Promise.all(keys.filter((id) => ids.includes(id)).map(loadModels));
    if (catalogRequest !== token || !dialog.open) return;
    if (!coordinatorTouched && !threadModel && !composerHarness && composerSelection?.modelHint) {
      for (const id of ids.filter((key) => !keys.includes(key))) {
        await loadModels(id);
        if (catalogRequest !== token || !dialog.open) return;
        if (resolveComposerChoice(composerSelection, [id])) break;
      }
    }
    if (!coordinatorTouched) {
      if (threadModel?.harness && ids.includes(threadModel.harness)) {
        const provider = availableProvider(threadModel.harness);
        const model = provider?.models.find((entry) => entry.id === threadModel.model)
          ?? provider?.models.find((entry) => entry.id === provider.defaultModel)
          ?? provider?.models[0];
        if (model) {
          const thinking = threadModel.thinking && model.thinking.includes(threadModel.thinking)
            ? threadModel.thinking
            : (model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '');
          coordinatorChoice = { harness: threadModel.harness, model: model.id, thinking };
        }
      } else if (composerSelection) {
        const resolved = resolveComposerChoice(composerSelection, ids);
        if (resolved) coordinatorChoice = resolved;
      }
    }
    if (!Object.values(team).some(modelFor) && !keys.some(defaultChoice)) {
      for (const id of ids.filter((key) => !keys.includes(key))) {
        await loadModels(id);
        if (catalogRequest !== token || !dialog.open) return;
        if (defaultChoice(id)) {
          team = Object.fromEntries(library.roles.map((role) => [role.id, { ...defaultChoice(id) }]));
          break;
        }
      }
    }
    fillDefaults();
    status = !ids.length ? 'Provider catalog is unavailable.'
      : ids.some(availableProvider) ? '' : 'No providers with available models.';
    redraw();
  }

  async function loadLibrary() {
    const request = libraryRequest = {};
    const priorLibrary = library;
    libraryReady = false;
    libraryProblem = 'Loading Crew library…';
    redraw();
    try {
      const localPresets = getStored(presetKey, []);
      const migrate = Array.isArray(localPresets) && localPresets.length;
      const next = migrate ? await api.backend.invoke('migrateCrewPresets', { presets: localPresets })
        : await api.backend.invoke('crewLibrary', {});
      if (migrate && JSON.stringify(getStored(presetKey, [])) === JSON.stringify(localPresets)) setStored(presetKey, []);
      if (libraryRequest !== request || !dialog.open) return;
      library = next;
      const selectedDefault = crewPresets.find(({ id }) => id === preset);
      if (selectedDefault && library.presets.some(({ label }) => crewPresetNameKey(label) === crewPresetNameKey(selectedDefault.label))) {
        applyPreset(preset);
      } else {
        reconcileDraft(priorLibrary);
      }
      fillDefaults();
      libraryReady = true;
      libraryProblem = '';
    } catch (error) {
      if (libraryRequest !== request || !dialog.open) return;
      libraryProblem = 'Could not load the Crew library. Reopen the launcher to retry.';
    }
    redraw();
  }

  function reconcileDraft(priorLibrary) {
    if (crewPresets.some(({ id }) => id === preset)) {
      // Keep explicitly chosen stages and apply updated defaults to stages inherited from a built-in preset.
      for (const stage of library.stages) {
        const previousDefault = priorLibrary.stages.find(({ id }) => id === stage.id)?.role;
        if (assignments[stage.id] && assignments[stage.id] === previousDefault) assignments[stage.id] = stage.role;
      }
    }
    assignments = crewConfiguration({ assignments }, library).assignments;
    const roles = new Set(library.roles.map(({ id }) => id));
    sharedRoles = new Set([...sharedRoles].filter((id) => roles.has(id) && isSharedRole(id)));
    team = Object.fromEntries(Object.entries(team).filter(([id]) => roles.has(id)));
    previous = Object.fromEntries(Object.entries(previous).filter(([id]) => id === coordinatorRoleId || roles.has(id)));
    if (!openRole || !needed(openRole)) openRole = preferredOpenRole();
  }

  function editLibrary(mode) {
    if (!libraryReady) return;
    menu = null;
    form.hidden = true;
    editorRoot.hidden = false;
    dialog.setAttribute('aria-labelledby', 'crew-edit-title');
    const close = () => {
      editor = null;
      editorRoot.replaceChildren();
      editorRoot.hidden = true;
      form.hidden = false;
      dialog.setAttribute('aria-labelledby', 'crew-launch-title');
      redraw();
      form.querySelector('[data-do="edit-' + mode + '"]')?.focus();
    };
    editor = openCrewEditor(editorRoot, {
      mode, library, draft: { assignments, team, sharedRoles: [...sharedRoles] },
      async onSave(next, draft) {
        const saved = await api.backend.invoke('saveCrewLibrary', next);
        const priorLibrary = library;
        library = saved;
        assignments = draft.assignments;
        sharedRoles = new Set(draft.sharedRoles ?? []);
        team = draft.team;
        reconcileDraft(priorLibrary);
        fillDefaults();
        close();
      },
      onClose: close,
    });
  }

  function launchDialog(copyDraft) {
    const project = localWorkspace();
    if (!project || dialog.open) return;
    directoryLabel.textContent = project;
    directoryLabel.title = project;
    const target = copyDraft ? activeCoordinator() : undefined;
    if (workspace !== project || !assignments) {
      workspace = project;
      pieces = [];
      attachments = [];
      sharedRoles = new Set();
      team = {};
      coordinatorChoice = null;
      previous = {};
      attempt = null;
      providerInfo = new Map();
      modelRequests = new Map();
      providerIds = [];
      taskField.value = '';
      applyPreset('feature');
    }
    if (coordinatorThread !== target) {
      pieces = [];
      attachments = [];
      taskField.value = '';
      attempt = null;
    }
    coordinatorThread = target;
    taskField.required = !target;
    taskField.placeholder = target ? 'Leave blank to use the discussion in this chat' : '';
    for (const id of providerInfo.keys()) if (!availableProvider(id)) providerInfo.delete(id);
    readingFiles = null;
    attachmentNotice = '';
    draftFileNotice = '';
    attachments = attachments.filter((file) => !file.fromDraft);
    const composer = copyDraft ? document.querySelector(composerSelector) : null;
    composerSelection = copyDraft && !target ? readComposerSelection(composer) : null;
    coordinatorTouched = false;
    if (copyDraft) {
      const editor = composer?.querySelector('[contenteditable="true"], textarea');
      const draft = (editor?.value ?? editor?.innerText ?? '').trim();
      if (draft) taskField.value = draft.slice(0, 8000);
    }
    menu = null;
    status = '';
    chooseTab('task');
    drawAttachments();
    dialog.showModal();
    taskField.focus();
    redraw();
    if (composer) void importDraftImages(composer);
    void loadLibrary();
    void loadCatalog(project);
  }

  function chooseTab(tab) {
    body.dataset.tab = tab;
    for (const item of dialog.querySelectorAll('.cc-tab')) item.setAttribute('aria-pressed', String(item.dataset.tab === tab));
  }

  function setMenu(type, id, anchor) {
    menu = menu?.type === type && menu.id === id ? null : { type, id };
    redraw();
    const fly = dialog.querySelector('.cc-flyout');
    if (fly) {
      const parent = fly.parentElement.getBoundingClientRect();
      const column = fly.closest('.cc-column').getBoundingClientRect();
      const below = column.bottom - parent.bottom - 12;
      const above = parent.top - column.top - 12;
      if (below < 190 && above > below) fly.classList.add('cc-fly-above');
      fly.style.setProperty('--cc-fly-space', Math.max(100, below < 190 && above > below ? above : below) + 'px');
      (fly.querySelector('.cc-search') ?? fly.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    } else if (anchor) dialog.querySelector(anchor)?.focus({ preventScroll: true });
  }

  sidebarButton.addEventListener('click', () => launchDialog(false));
  composerButton.addEventListener('click', () => launchDialog(true));
  const shortcut = (event) => {
    if (event.ctrlKey && event.shiftKey && event.code === 'KeyL' && localWorkspace() && !dialog.open) {
      event.preventDefault();
      launchDialog(true);
    }
  };
  document.addEventListener('keydown', shortcut);

  form.addEventListener('input', (event) => {
    const control = event.target;
    if (control.matches('.cc-search')) {
      const query = control.value.trim().toLowerCase();
      for (const option of control.parentElement.querySelectorAll('.cc-option')) {
        option.hidden = !option.textContent.toLowerCase().includes(query);
      }
    } else {
      if (control === iterationsField || control === unlimitedField) {
        iterationsField.disabled = unlimitedField.checked;
        preset = 'custom';
        drawStages();
      } else if (control.dataset.part !== undefined) {
        pieces[Number(control.dataset.part)] = control.value;
        drawStages();
      }
      updateSummary();
    }
  });
  form.addEventListener('change', (event) => {
    const element = event.target;
    const { id } = element.dataset;
    if (element === splitField) {
      if (!splitField.checked) parallelField.checked = false;
      preset = 'custom';
      drawTask();
    } else if (element === parallelField) {
      preset = 'custom';
      fillDefaults();
    } else if (element.dataset.do === 'stage') {
      const stage = library.stages.find((entry) => entry.id === id);
      if (element.checked) assignments[id] = stage.role;
      else delete assignments[id];
      preset = 'custom';
    } else if (element.dataset.do === 'role') {
      if (element.checked && isSharedRole(id)) {
        sharedRoles.add(id);
        fillDefaults();
        openRole = id;
      } else if (!element.checked) {
        sharedRoles.delete(id);
        for (const key of Object.keys(assignments)) if (assignments[key] === id) delete assignments[key];
      }
      preset = 'custom';
    } else if (element === fileInput) {
      attachmentNotice = addAttachments(Array.from(fileInput.files, (file) => ({ name: file.name, blob: file })));
      fileInput.value = '';
      drawAttachments();
    } else return;
    menu = null;
    redraw();
    if (element.dataset.do === 'stage' || element.dataset.do === 'role') {
      dialog.querySelector('[data-do="' + element.dataset.do + '"][data-id="' + id + '"]')?.focus({ preventScroll: true });
    }
  });

  function configuration() {
    const enabledRoles = activeRoles();
    return {
      assignments: { ...assignments }, enabledRoles, split: splitField.checked, parallel: splitField.checked && parallelField.checked,
      maxIterations: unlimitedField.checked ? null : iterationsField.valueAsNumber,
      team: Object.fromEntries(enabledRoles.filter((id) => team[id]).map((id) => [id, team[id]])),
      ...(coordinatorChoice && modelFor(coordinatorChoice) ? { coordinator: coordinatorChoice } : {}),
    };
  }

  function movePiece(from, to) {
    if (to < 0 || to >= pieces.length || from === to) return;
    pieces.splice(to, 0, ...pieces.splice(from, 1));
    drawTask();
    subfeatures.querySelector('[data-index="' + to + '"]')?.focus();
  }

  form.addEventListener('dragstart', (event) => {
    const handle = event.target.closest('.cc-grip');
    if (handle) {
      dragIndex = Number(handle.dataset.index);
      event.dataTransfer.setData('text/plain', String(dragIndex));
    }
  });
  form.addEventListener('dragover', (event) => { if (dragIndex !== undefined && event.target.closest('.cc-piece')) event.preventDefault(); });
  form.addEventListener('drop', (event) => {
    const row = event.target.closest('.cc-piece');
    if (row && dragIndex !== undefined) {
      event.preventDefault();
      movePiece(dragIndex, Number(row.dataset.piece));
    }
    dragIndex = undefined;
  });
  form.addEventListener('dragend', () => { dragIndex = undefined; });
  form.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.key === 'Enter') { event.preventDefault(); form.requestSubmit(submit); }
    const handle = event.target.closest('.cc-grip');
    if (handle && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const from = Number(handle.dataset.index);
      movePiece(from, from + (event.key === 'ArrowUp' ? -1 : 1));
    }
  });

  form.addEventListener('click', async (event) => {
    const control = event.target.closest('button[data-do]');
    if (pending) return;
    if (!control) {
      if (menu && !event.target.closest('.cc-flyout, .cc-check')) { menu = null; redraw(); }
      return;
    }
    const { do: action, id, value, type, index } = control.dataset;
    if (action === 'close') { dialog.close(); return; }
    if (action === 'tab') { chooseTab(control.dataset.tab); menu = null; redraw(); return; }
    if (action === 'edit-roles' || action === 'edit-stages') { editLibrary(action.slice(5)); return; }
    if (action === 'attach') { fileInput.click(); return; }
    if (action === 'preset-menu') { setMenu('preset'); return; }
    if (action === 'stage-menu') { setMenu('stage', id); return; }
    if (action === 'team-menu') {
      if (value === 'provider' && (menu?.type !== value || menu.id !== id)) {
        const project = workspace;
        const scan = providerScan = {};
        setMenu(value, id);
        const openMenu = menu;
        const missing = providerIds.filter((key) => !providerInfo.has(key));
        for (let offset = 0; offset < missing.length && providerScan === scan && workspace === project; offset += 4) {
          await Promise.all(missing.slice(offset, offset + 4).map(loadModels));
        }
        if (providerScan === scan) providerScan = null;
        if (dialog.open && menu === openMenu && workspace === project) {
          fillDefaults();
          if (providerIds.some(availableProvider) && status === 'No providers with available models.') status = '';
          menu = null;
          setMenu(value, id);
        }
      } else setMenu(value, id);
      return;
    }
    if (action === 'preset') {
      applyPreset(value, true);
      if (value.startsWith('saved-')) void loadCatalog(workspace);
    }
    if (action === 'pick-stage-role') {
      assignments[id] = value;
      preset = 'custom';
    }
    if (action === 'role-open' && needed(id)) openRole = openRole === id ? null : id;
    if (action === 'pick-team') {
      const currentChoice = id === coordinatorRoleId ? coordinatorChoice : team[id];
      let nextChoice;
      if (type === 'provider') {
        previous[id] = currentChoice;
        nextChoice = defaultChoice(value);
      } else if (type === 'model') {
        const provider = availableProvider(currentChoice.harness);
        const model = provider.models.find((entry) => entry.id === value);
        nextChoice = { ...currentChoice, model: value, thinking: model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '' };
      } else nextChoice = { ...currentChoice, thinking: value };
      if (id === coordinatorRoleId) {
        coordinatorChoice = nextChoice;
        coordinatorTouched = true;
      } else team[id] = nextChoice;
    }
    if (action === 'switch-back') {
      if (id === coordinatorRoleId) {
        coordinatorChoice = previous[id];
        coordinatorTouched = true;
      } else team[id] = previous[id];
      delete previous[id];
    }
    if (action === 'last-run') {
      const saved = getStored(lastRunKey, null);
      if (saved) {
        const config = crewConfiguration(saved, library);
        assignments = config.assignments;
        sharedRoles = new Set(config.enabledRoles.filter(isSharedRole));
        team = config.team;
        if (config.coordinator) {
          coordinatorChoice = { ...config.coordinator };
          coordinatorTouched = true;
        }
        splitField.checked = config.split;
        parallelField.checked = config.parallel;
        setIterations(config.maxIterations);
        preset = 'custom';
        openRole = preferredOpenRole();
        drawTask();
        void loadCatalog(workspace);
      }
    }
    if (action === 'save-preset') {
      showPresetForm();
      return;
    }
    if (action === 'add-piece' && pieces.length < 50) {
      pieces.push('');
      drawTask();
      subfeatures.querySelector('[data-part="' + (pieces.length - 1) + '"]')?.focus();
    }
    if (action === 'remove-piece') { pieces.splice(Number(index), 1); drawTask(); }
    if (action === 'remove-file') { attachments.splice(Number(index), 1); drawAttachments(); }
    menu = null;
    redraw();
  });

  function showPresetForm() {
    const promptDialog = document.createElement('dialog');
    promptDialog.className = 'crew-dialog crew-surface cc-preset-dialog';
    promptDialog.setAttribute('aria-label', 'Save as preset');
    promptDialog.innerHTML = '<form method="dialog"><label class="cc-field">Preset name<input class="cc-input" name="preset" maxlength="80" required></label>'
      + '<small role="status"></small><div><button type="button" class="cc-button cc-secondary">Cancel</button>'
      + '<button type="submit" class="cc-button cc-primary">Save preset</button></div></form>';
    document.body.append(promptDialog);
    const cancel = promptDialog.querySelector('[type="button"]');
    const save = promptDialog.querySelector('[type="submit"]');
    const name = promptDialog.querySelector('input');
    name.value = library.presets.find(({ id }) => id === preset)?.label ?? '';
    cancel.onclick = () => promptDialog.close();
    promptDialog.addEventListener('cancel', (event) => { if (save.disabled) event.preventDefault(); });
    promptDialog.addEventListener('submit', async (event) => {
      event.preventDefault();
      const label = name.value.trim();
      if (!label || !seq().length) return;
      if (save.disabled) return;
      save.disabled = true;
      cancel.disabled = true;
      const entry = { id: 'saved-' + crypto.randomUUID(), label, ...configuration() };
      try {
        const saved = await api.backend.invoke('saveCrewPreset', { revision: library.revision, entry });
        library = saved.library;
        preset = saved.presetId;
        promptDialog.close();
        redraw();
      } catch (error) {
        promptDialog.querySelector('[role="status"]').textContent = error.message;
        save.disabled = false;
        cancel.disabled = false;
      }
    });
    promptDialog.addEventListener('close', () => promptDialog.remove(), { once: true });
    promptDialog.showModal();
  }

  dialog.addEventListener('cancel', (event) => {
    if (editor) {
      event.preventDefault();
      editor.escape();
    } else if (pending || menu) {
      event.preventDefault();
      menu = null;
      redraw();
    }
  });

  async function uploadAttachments(requestId) {
    const files = [];
    for (const [index, { name, blob }] of attachments.entries()) {
      for (let offset = 0; offset < blob.size; offset += crewAttachmentChunk) {
        const bytes = new Uint8Array(await blob.slice(offset, offset + crewAttachmentChunk).arrayBuffer());
        const data = bytes.toBase64 ? bytes.toBase64() : btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
        await api.backend.invoke('crewAttachmentChunk', { requestId, index, offset, size: blob.size, data });
      }
      files.push(blob.size ? { name, size: blob.size } : { name, data: '' });
    }
    return files;
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending || submit.disabled) return;
    if (workspace !== localWorkspace() || (coordinatorThread && coordinatorThread !== activeCoordinator())) {
      status = 'The launch destination changed. Reopen the launcher.';
      updateSummary();
      return;
    }
    const config = configuration();
    const description = taskField.value.trim() || (coordinatorThread ? contextualTask : '');
    const plan = { ...config, description, subfeatures: pieces };
    const libraryRevision = library.revision;
    try { checkedCrewPlan(plan, library); } catch (error) { status = error.message; updateSummary(); return; }
    const key = JSON.stringify([workspace, coordinatorThread, libraryRevision, plan, attachments.map(({ id }) => id)]);
    if (attempt?.key !== key) attempt = { key, requestId: crypto.randomUUID() };
    pending = true;
    body.inert = true;
    status = attempt.thread ? 'Opening crew thread…' : attachments.length ? 'Sending attachments…' : 'Starting Crew…';
    updateSummary();
    try {
      if (!attempt.thread) {
        const files = await uploadAttachments(attempt.requestId);
        status = coordinatorThread ? 'Starting Crew in this chat…' : 'Starting the coordinator chat…';
        updateSummary();
        let result = await api.backend.invoke('launch', {
          workspace, plan, libraryRevision, attachments: files, requestId: attempt.requestId,
          ...(coordinatorThread ? { coordinatorThread } : {}),
        });
        while (result.status === 'pending' && !api.signal?.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 350));
          if (api.signal?.aborted) return;
          result = await api.backend.invoke('launchStatus', { requestId: attempt.requestId });
        }
        if (api.signal?.aborted) return;
        if (result.status !== 'ready') throw new Error(result.message || 'Crew lost the launch status. Retry to recover this launch.');
        attempt.thread = result.thread;
        attempt.name = result.name;
      }
      if (!coordinatorThread || activeCoordinator() !== attempt.thread) await api.navigate.openThread(attempt.thread);
      afterLaunch?.(attempt.thread);
      setStored(lastRunKey, config);
      workspace = undefined;
      coordinatorThread = undefined;
      attempt = null;
      catalogRequest = null;
      dialog.close();
    } catch (error) {
      status = attempt?.thread ? (attempt.name ? 'Crew · ' + attempt.name : 'Crew thread') + ' is ready. Launch again to open it.'
        : String(error?.message || 'Could not launch Crew.');
    } finally {
      pending = false;
      body.inert = false;
      updateSummary();
    }
  });
  return () => {
    catalogRequest = null;
    libraryRequest = null;
    observer.disconnect();
    stopWatching?.();
    document.removeEventListener('keydown', shortcut);
    if (frame) cancelAnimationFrame(frame);
    sidebarSlot?.dispose();
    composerSlot?.dispose();
    dialog.remove();
  };
}
