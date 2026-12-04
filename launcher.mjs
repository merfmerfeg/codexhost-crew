import { crewAttachmentBytes, crewAttachmentChunk, crewAttachmentLimit, crewGroups, crewPresets, crewRoles, crewStages, checkedCrewPlan } from './crew-model.mjs';
import { crewIcon, crewLevel, crewMeter, html } from './crew-icons.mjs';

const presetKey = 'crew.custom-presets';
const lastRunKey = 'crew.last-plan';
const composerSelector = '[data-cx-region="conversation"] [data-composer-card]';
const getStored = (key, fallback) => {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
};
const setStored = (key, value) => {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Read-only browser storage. */ }
};
const roleName = (id) => crewRoles.find((role) => role.id === id)?.label ?? 'You';
const button = (className, action, content, attributes = '') =>
  '<button type="button" class="' + className + '" data-do="' + action + '" ' + attributes + '>' + content + '</button>';
const check = (action, id, checked, name, disabled = false) => '<input type="checkbox" class="cc-check" data-do="' + action + '" data-id="' + id
  + '" aria-label="' + html(name) + '"' + (checked ? ' checked' : '') + (disabled ? ' disabled' : '') + '>';

export function activateLauncher(api) {
  const dialog = document.createElement('dialog');
  dialog.className = 'crew-dialog crew-surface';
  dialog.setAttribute('aria-labelledby', 'crew-launch-title');
  dialog.innerHTML = `<form class="cc-form">
    <header class="cc-dialog-header"><h2 id="crew-launch-title">New crew run<small class="cc-narrow-heading"></small></h2>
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
        <label class="cc-toggle-row"><input type="checkbox" class="cc-switch" name="split"><span>Split into subfeatures
          <small class="cc-split-hint">Subfeatures run one after another. Leave the list empty and the coordinator will propose a split after research.</small></span></label>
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
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const body = dialog.querySelector('.cc-dialog-body');
  const taskField = form.elements.namedItem('description');
  const splitField = form.elements.namedItem('split');
  const subfeatures = dialog.querySelector('.cc-subfeatures');
  const stageColumn = dialog.querySelector('.cc-stages');
  const teamColumn = dialog.querySelector('.cc-team');
  const submit = dialog.querySelector('[type="submit"]');
  const fileInput = dialog.querySelector('input[type="file"]');
  const sidebarButton = document.createElement('button');
  sidebarButton.type = 'button';
  sidebarButton.className = 'crew-entry cc-new-crew';
  sidebarButton.innerHTML = crewIcon('crew') + '<span>New crew</span><small>Ctrl+Shift+L</small>';
  const composerButton = document.createElement('button');
  composerButton.type = 'button';
  composerButton.className = 'crew-entry cc-composer-crew';
  composerButton.innerHTML = crewIcon('crew') + 'Crew';
  for (const entry of [sidebarButton, composerButton]) entry.setAttribute('aria-haspopup', 'dialog');

  let sidebarSlot;
  let composerSlot;
  let frame;
  let workspace;
  let assignments;
  let team;
  let pieces;
  let attachments;
  let preset;
  let customPresets = getStored(presetKey, []);
  if (!Array.isArray(customPresets)) customPresets = [];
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
      entry.title = usable ? 'Launch a crew · Ctrl+Shift+L' : 'Open a project to launch a crew';
    }
    syncEntries();
  }
  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(() => { frame = undefined; syncEntries(); });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  const stopWatching = api.session.onChange(refreshContext);
  refreshContext();

  const providerName = (id) => api.harnesses?.describe(id)?.name ?? (id === 'codex' ? 'Codex' : id);
  const availableProvider = (id) => {
    const info = providerInfo.get(id);
    return info?.ready && info.models.length ? info : undefined;
  };
  const modelFor = (choice) => availableProvider(choice?.harness)?.models.find(({ id }) => id === choice?.model);
  const seq = () => crewStages.filter(({ id }) => Object.hasOwn(assignments, id));
  const needed = (role) => Object.values(assignments).includes(role);
  const activeRoles = () => crewRoles.map(({ id }) => id).filter(needed);
  const preferredOpenRole = () => needed('developer') ? 'developer' : activeRoles()[0];
  const roleTag = (role) => crewIcon(role, 12) + html(roleName(role));
  const levelContent = (model, level) => model?.thinking.length
    ? crewMeter(model.thinking, level) + html(crewLevel(level) || 'Default') : 'No levels';
  function defaultChoice(harness) {
    const provider = availableProvider(harness);
    const model = provider?.models.find(({ id }) => id === provider.defaultModel) ?? provider?.models[0];
    if (!model) return null;
    return { harness, model: model.id, thinking: model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '' };
  }

  function updateSummary() {
    const count = pieces.filter((part) => part.trim()).length;
    dialog.querySelector('.cc-narrow-heading').textContent =
      splitField.checked && count ? count + ' subfeatures' : '';
    dialog.querySelector('.cc-split-hint').textContent = 'Subfeatures run one after another. Leave the list empty and the coordinator will propose a split'
      + (Object.hasOwn(assignments, 'research') ? ' after research.' : '.');
    const summary = dialog.querySelector('.cc-summary');
    summary.innerHTML = seq().length + ' stages · ' + activeRoles().length + ' roles'
      + (splitField.checked && count ? ' · ' + count + ' subfeatures' : '')
      + '<span>' + html(status || 'Opens a new thread') + '</span>';
    submit.disabled = pending || readingFiles || !taskField.value.trim() || !seq().length
      || crewRoles.some(({ id }) => needed(id) && !modelFor(team[id]));
  }

  function drawTask() {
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
    const custom = customPresets.map((entry, index) => ({ id: 'saved-' + index, label: entry.label }));
    const presetList = [...crewPresets, ...custom];
    const label = presetList.find(({ id }) => id === preset)?.label ?? 'Custom';
    const count = pieces.filter((name) => name.trim()).length;
    const stageRow = ({ id, role, label: stageLabel }) => {
      const enabled = Object.hasOwn(assignments, id);
      const assignee = assignments[id] ?? role;
      const shown = menu?.type === 'stage' && menu.id === id;
      const options = crewRoles.map((entry) =>
        button('cc-option', 'pick-stage-role', roleTag(entry.id), 'data-id="' + id + '" data-value="' + entry.id + '"')).join('');
      return '<div class="cc-stage-row' + (enabled ? '' : ' cc-off') + '">' + check('stage', id, enabled, stageLabel)
        + '<span>' + stageLabel + '</span><div class="cc-choice">' + (role === 'user' ? '<span class="cc-role-chip">' + roleTag('user') + '</span>'
          : button('cc-role-chip', 'stage-menu', roleTag(assignee) + crewIcon('down', 12),
            'aria-expanded="' + Boolean(shown) + '" data-id="' + id + '"' + (enabled ? '' : ' disabled')))
        + (shown ? flyout(options) : '') + '</div></div>';
    };
    stageColumn.innerHTML = '<div class="cc-field"><span>Preset</span><div class="cc-choice">'
      + button('cc-dropdown', 'preset-menu', '<span>' + html(label) + '<small>' + seq().length + ' stages · ' + activeRoles().length + ' roles</small></span>' + crewIcon('down'),
        'aria-label="Preset" aria-expanded="' + Boolean(menu?.type === 'preset') + '"')
      + (menu?.type === 'preset' ? flyout(presetList.map(({ id, label: title }) =>
        button('cc-option', 'preset', html(title), 'data-value="' + id + '"')).join('')) : '') + '</div></div>'
      + '<h3>Stages <small>' + seq().length + ' of ' + crewStages.length + '</small></h3><div class="cc-stage-list">'
      + (splitField.checked ? crewGroups.map(({ id, label: groupLabel }) => '<h4>' + groupLabel + '<small>'
        + (id === 'each' ? (count ? '× ' + count : 'to be planned') : 'once') + '</small></h4>'
        + crewStages.filter((stage) => stage.group === id).map(stageRow).join('')).join('') : crewStages.map(stageRow).join(''))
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
    const teamRows = crewRoles.map(({ id, label }) => {
      const chosen = needed(id);
      const active = chosen && openRole === id;
      const choice = team[id];
      const provider = availableProvider(choice?.harness);
      const model = modelFor(choice);
      const values = model?.thinking ?? [];
      const providerItems = providerIds.filter(availableProvider).map((key) =>
        option('provider', id, key, html(providerName(key)), html(key), key === choice?.harness)).join('')
        || '<small class="cc-provider-empty" role="status">'
        + (providerScan || modelRequests.size ? 'Checking providers…' : 'No providers with available models.') + '</small>';
      const modelItems = provider?.models.map(({ id: key, label: title }) =>
        option('model', id, key, html(title), '<code>' + html(key) + '</code>', key === choice?.model)).join('') ?? '';
      const reasonItems = values.map((level) => option('reasoning', id, level, crewMeter(values, level)
        + html(crewLevel(level)), '', level === choice?.thinking)).join('');
      return '<article class="cc-role' + (chosen ? '' : ' cc-off') + (active ? ' cc-role-open' : '') + '">'
        + '<div class="cc-role-top">' + check('role', id, chosen, label, !chosen)
        + button('cc-role-summary', 'role-open', '<span class="cc-role-title"><span class="cc-role-glyph">' + crewIcon(id) + '</span><b>' + label + '</b>'
          + (!chosen ? '<small>Not needed · no stages</small>'
            : !active && model ? '<small class="cc-reasoning">' + levelContent(model, choice.thinking) + '</small>' : '')
          + crewIcon(active ? 'up' : 'down') + '</span>'
          + (chosen && !active && choice ? '<span class="cc-role-model"><small>' + html(providerName(choice.harness)) + '</small>'
            + html(model?.label ?? choice.model) + '</span>' : ''), 'data-id="' + id + '" aria-expanded="' + active + '"' + (chosen ? '' : ' disabled')) + '</div>'
        + (active && chosen ? '<div class="cc-role-editor">'
          + picker(id, 'provider', 'Provider', html(choice ? providerName(choice.harness) : 'Select provider'), providerItems)
          + (previous[id] ? '<div class="cc-note">Provider changed. ' + button('cc-text-button', 'switch-back', 'Switch back', 'data-id="' + id + '"') + '</div>' : '')
          + picker(id, 'model', 'Model', model ? html(model.label) + '<code>' + html(model.id) + '</code>' : 'Select model', modelItems, !provider?.models.length)
          + picker(id, 'reasoning', 'Reasoning level', values.length ? '<span class="cc-reasoning">' + levelContent(model, choice.thinking) + '</span>' : 'Not supported', reasonItems, !values.length)
          + (values.length ? '<small>' + html(model.label) + ' has ' + values.length + ' levels'
            + (provider.defaultThinking ? ' · default is ' + html(crewLevel(provider.defaultThinking)) : '') + '</small>' : '') + '</div>' : '') + '</article>';
    });
    teamColumn.innerHTML = '<h3>Team <small>' + activeRoles().length + ' of ' + crewRoles.length + ' roles '
      + button('cc-text-button', 'last-run', 'Same as last run', getStored(lastRunKey, null) ? '' : 'disabled') + '</small></h3>'
      + '<div class="cc-role-list">' + teamRows.join('') + '</div>';
  }

  function redraw() {
    if (openRole && !needed(openRole)) openRole = null;
    drawStages();
    drawTeam();
    updateSummary();
  }

  function applyPreset(id) {
    const saved = id.startsWith('saved-') ? customPresets[Number(id.slice(6))] : null;
    const base = crewPresets.find((entry) => entry.id === id) ?? crewPresets[1];
    assignments = saved?.assignments ? { ...saved.assignments }
      : Object.fromEntries(crewStages.filter((stage) => base.stages.includes(stage.id)).map((stage) => [stage.id, stage.role]));
    splitField.checked = saved?.split ?? base.split;
    team = saved?.team ? { ...saved.team } : (team ?? {});
    preset = id;
    openRole = preferredOpenRole();
    drawTask();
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
    for (const { id } of crewRoles) {
      if (!team[id] || !modelFor(team[id])) {
        const choice = (id === 'developer' || id === 'tester' ? codex ?? alternate : alternate ?? codex);
        if (choice) team[id] = { ...choice };
      }
    }
  }

  async function loadCatalog(project) {
    const token = catalogRequest = {};
    const ids = await api.backend.invoke('crewProviders', { workspace: project }).catch(() => []);
    if (catalogRequest !== token) return;
    providerIds = ids;
    const keys = [...new Set(['codex', 'claude-code', ...Object.values(team).map((choice) => choice.harness)])];
    await Promise.all(keys.filter((id) => ids.includes(id)).map(loadModels));
    if (catalogRequest !== token || !dialog.open) return;
    if (!Object.values(team).some(modelFor) && !keys.some(defaultChoice)) {
      for (const id of ids.filter((key) => !keys.includes(key))) {
        await loadModels(id);
        if (catalogRequest !== token || !dialog.open) return;
        if (defaultChoice(id)) {
          team = Object.fromEntries(crewRoles.map((role) => [role.id, { ...defaultChoice(id) }]));
          break;
        }
      }
    }
    fillDefaults();
    status = !ids.length ? 'Provider catalog is unavailable.'
      : ids.some(availableProvider) ? '' : 'No providers with available models.';
    redraw();
  }

  function launchDialog(copyDraft) {
    const project = localWorkspace();
    if (!project || dialog.open) return;
    if (workspace !== project || !assignments) {
      workspace = project;
      pieces = [];
      attachments = [];
      team = {};
      previous = {};
      attempt = null;
      providerInfo = new Map();
      modelRequests = new Map();
      providerIds = [];
      taskField.value = '';
      applyPreset('feature');
    }
    for (const id of providerInfo.keys()) if (!availableProvider(id)) providerInfo.delete(id);
    readingFiles = null;
    attachmentNotice = '';
    draftFileNotice = '';
    attachments = attachments.filter((file) => !file.fromDraft);
    const composer = copyDraft ? document.querySelector(composerSelector) : null;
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
      if (control.dataset.part !== undefined) {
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
      preset = 'custom';
      drawTask();
    } else if (element.dataset.do === 'stage') {
      const stage = crewStages.find((entry) => entry.id === id);
      if (element.checked) assignments[id] = stage.role;
      else delete assignments[id];
      preset = 'custom';
    } else if (element.dataset.do === 'role' && !element.checked) {
      for (const key of Object.keys(assignments)) if (assignments[key] === id) delete assignments[key];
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
    return { assignments: { ...assignments }, enabledRoles, split: splitField.checked,
      team: Object.fromEntries(enabledRoles.filter((id) => team[id]).map((id) => [id, team[id]])) };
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
      applyPreset(value);
      if (value.startsWith('saved-')) void loadCatalog(workspace);
    }
    if (action === 'pick-stage-role') {
      assignments[id] = value;
      preset = 'custom';
    }
    if (action === 'role-open' && needed(id)) openRole = openRole === id ? null : id;
    if (action === 'pick-team') {
      if (type === 'provider') {
        previous[id] = team[id];
        team[id] = defaultChoice(value);
      } else if (type === 'model') {
        const provider = availableProvider(team[id].harness);
        const model = provider.models.find((entry) => entry.id === value);
        team[id] = { ...team[id], model: value, thinking: model.thinking.includes(provider.defaultThinking) ? provider.defaultThinking : model.thinking[0] ?? '' };
      } else team[id] = { ...team[id], thinking: value };
    }
    if (action === 'switch-back') { team[id] = previous[id]; delete previous[id]; }
    if (action === 'last-run') {
      const saved = getStored(lastRunKey, null);
      if (saved) {
        assignments = { ...saved.assignments };
        team = { ...saved.team };
        splitField.checked = saved.split;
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
      + '<div><button type="button" class="cc-button cc-secondary">Cancel</button><button class="cc-button cc-primary">Save preset</button></div></form>';
    document.body.append(promptDialog);
    promptDialog.querySelector('[type="button"]').onclick = () => promptDialog.close();
    promptDialog.addEventListener('submit', (event) => {
      const label = promptDialog.querySelector('input').value.trim();
      if (!label || !seq().length) { event.preventDefault(); return; }
      customPresets = [...customPresets, { label, ...configuration() }];
      setStored(presetKey, customPresets);
      preset = 'saved-' + (customPresets.length - 1);
      redraw();
    });
    promptDialog.addEventListener('close', () => promptDialog.remove(), { once: true });
    promptDialog.showModal();
  }

  dialog.addEventListener('cancel', (event) => {
    if (pending || menu) {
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
    if (workspace !== localWorkspace()) {
      status = 'The project changed. Reopen the launcher.';
      updateSummary();
      return;
    }
    const config = configuration();
    const plan = { ...config, description: taskField.value, subfeatures: pieces };
    try { checkedCrewPlan(plan); } catch (error) { status = error.message; updateSummary(); return; }
    const key = JSON.stringify([workspace, plan, attachments.map(({ id }) => id)]);
    if (attempt?.key !== key) attempt = { key, requestId: crypto.randomUUID() };
    pending = true;
    body.inert = true;
    status = attempt.thread ? 'Opening crew thread…' : attachments.length ? 'Sending attachments…' : 'Naming and opening crew thread…';
    updateSummary();
    try {
      if (!attempt.thread) {
        const files = await uploadAttachments(attempt.requestId);
        status = 'Naming and opening crew thread…';
        updateSummary();
        const result = await api.backend.invoke('launch', { workspace, plan, attachments: files, requestId: attempt.requestId });
        attempt.thread = result.thread;
        attempt.name = result.name;
      }
      await api.navigate.openThread(attempt.thread);
      setStored(lastRunKey, config);
      workspace = undefined;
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
    observer.disconnect();
    stopWatching?.();
    document.removeEventListener('keydown', shortcut);
    if (frame) cancelAnimationFrame(frame);
    sidebarSlot?.dispose();
    composerSlot?.dispose();
    dialog.remove();
  };
}
