export function activatePanel(api, { getThread, observeThread, observeLayout, mount, unmount, renderOverride }) {
  const mainStages = [1, 3, 4, 5, 6];
  const expanded = new Map();
  const openSections = new Set();
  const choicesKey = (choice) => JSON.stringify([choice?.harness, choice?.model, choice?.thinking || '']);
  let thread = null;
  let view = null;
  let lastView = '';
  let pending = null;
  let disposed = false;
  let heading, detail, toggle;
  const active = () => !disposed && !api.signal.aborted;

  function el(tag, classes = '', text = null) {
    const node = document.createElement(tag);
    if (classes) node.className = classes.split(' ').map((name) => 'bf-' + name).join(' ');
    if (text !== null) node.textContent = text;
    return node;
  }

  function button(classes, label) {
    const node = el('button', classes, label);
    node.type = 'button';
    return node;
  }

  function badge(state) {
    const icon = el('span', 'status-icon');
    icon.dataset.state = state;
    icon.textContent = { done: '✓', rework: '↶', stopped: '!', waiting: '!', current: '•' }[state] || '○';
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  const root = el('section', 'root');
  root.setAttribute('aria-label', 'Crew');

  function detach() {
    root.remove();
    unmount?.();
  }

  function dock() {
    if (!view) return;
    const placement = mount(root, thread);
    if (!placement) {
      detach();
      return;
    }
    if (root.dataset.placement !== placement) {
      root.dataset.placement = placement;
      applyExpanded();
    }
  }

  function applyExpanded() {
    if (!heading || !view) return;
    const open = expanded.get(view.runId) ?? (root.dataset.placement === 'summary');
    heading.setAttribute('aria-expanded', String(open));
    detail.hidden = !open;
    toggle.textContent = open ? '⌃' : '⌄';
  }

  function providerName(id) {
    return id ? (api.harnesses?.describe(id)?.name || id) : '—';
  }

  function effortName(id, supported = true) {
    if (!supported) return 'Не поддерживается';
    const labels = { auto: 'Авто', low: 'Низкий', medium: 'Средний', high: 'Высокий',
      xhigh: 'Очень высокий', max: 'Максимальный', ultra: 'Ультра', ultracode: 'Ultracode', off: 'Выключен' };
    return id ? (Object.hasOwn(labels, id) ? labels[id] : id) : 'По умолчанию';
  }

  const terminalTitle = (progress) => progress.kind === 'stopped' ? 'Фича остановлена'
    : progress.completed?.includes(6) ? 'Фича принята' : 'Фича завершена';
  const stageTitle = (view, index = view.progress.current, round = view.progress.round) => {
    if (index === null || index === undefined) return 'Этап уточняется';
    const label = index === 1 ? 'Исследование' : view.stages[index];
    return [label, round ? 'круг ' + round : ''].filter(Boolean).join(' · ');
  };

  function statusOf(progress) {
    if (progress.kind === 'done' || progress.finished) return 'done';
    if (progress.kind === 'stopped') return 'stopped';
    if (progress.kind === 'waiting') return 'waiting';
    return 'current';
  }

  function stateOfStage(progress, index) {
    if (progress.current === index) return progress.kind === 'waiting' ? 'waiting' : 'current';
    if (progress.rework?.from === index) return 'rework';
    return progress.completed?.includes(index) ? 'done' : 'pending';
  }

  function timeLabel(iso) {
    return iso ? new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
  }

  function duration(from, to) {
    if (!from || !to) return '';
    const minutes = Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 60000));
    return minutes < 60 ? minutes + ' мин' : Math.floor(minutes / 60) + ' ч ' + minutes % 60 + ' мин';
  }

  function disclosure(view, key, title, content) {
    const id = view.runId + '/' + key;
    const node = el('details', 'disclosure');
    node.open = openSections.has(id);
    node.append(el('summary', 'disclosure-label', title), content);
    node.addEventListener('toggle', () => {
      if (!node.isConnected) return;
      if (node.open) openSections.add(id);
      else openSections.delete(id);
    });
    return node;
  }

  function stages(view, indices) {
    const list = el('ol', 'stages');
    for (const index of indices) {
      const state = stateOfStage(view.progress, index);
      const item = el('li', 'stage');
      item.dataset.state = state;
      const active = view.progress.current === index;
      if (active) item.setAttribute('aria-current', 'step');
      const label = stageTitle(view, index, active ? view.progress.round : null);
      item.append(badge(state), el('span', 'stage-label', label));
      if (state === 'done') item.append(el('span', 'sr-only', 'Пройдено'));
      if (state === 'rework') item.append(el('span', 'stage-meta', 'Возврат'));
      list.append(item);
    }
    return list;
  }

  function history(view) {
    const events = view.progress.history ?? [];
    const list = el('ol', 'history');
    for (const event of events) {
      const item = el('li', 'history-item');
      const title = event.kind === 'stopped' ? 'Остановка' : event.kind === 'done'
        ? 'Завершение' : stageTitle(view, event.stage, event.round);
      const copy = el('span', 'history-copy');
      copy.append(el('strong', '', title));
      if (event.note) copy.append(el('small', 'muted', event.note));
      item.append(el('time', 'stage-meta', event.timeLabel || timeLabel(event.at)), copy);
      list.append(item);
    }
    return events.length ? disclosure(view, 'history', 'История этапов', list) : null;
  }

  function renderTeam(view) {
    if (!view.choices) return null;
    const box = el('section', 'section');
    box.append(el('h3', 'label', 'Команда'));
    for (const role of view.roles) {
      const choice = view.choices[role.id];
      if (!choice) continue;
      const row = el('div', 'team-line');
      row.append(el('strong', '', role.label),
        el('small', 'muted', [providerName(choice.harness), choice.model, effortName(choice.thinking)].filter(Boolean).join(' · ')));
      if (view.progress.role === role.id) row.dataset.current = 'true';
      box.append(row);
    }
    return box;
  }

  function renderProgress(view) {
    const progress = view.progress;
    const panel = el('div', 'progress');
    if (progress.invalid) panel.append(el('p', 'notice', 'Статус показан по Markdown. Проверь status.json.'));
    if (progress.missing) {
      panel.append(el('p', 'muted', 'Журнал фичи пока недоступен.'));
      return panel;
    }
    const state = statusOf(progress);
    const terminal = state === 'done' || state === 'stopped';
    const card = el('section', 'card');
    card.dataset.state = state;
    if (terminal) {
      const title = el('h3', 'card-title terminal-title');
      title.append(badge(state), document.createTextNode(terminalTitle(progress)));
      card.append(title);
      const elapsed = duration(progress.startedAt, progress.endedAt);
      if (progress.endedAt) {
        const date = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(progress.endedAt));
        card.append(el('p', 'muted', [date, elapsed].filter(Boolean).join(' · ')));
      }
      if (progress.summary || progress.detail) card.append(el('p', 'card-copy', progress.summary || progress.detail));
      if (progress.facts?.length) {
        const facts = el('dl', 'facts');
        for (const fact of progress.facts) facts.append(el('dt', 'muted', fact.label), el('dd', '', fact.value));
        card.append(facts);
      }
      panel.append(card);
      const timeline = history(view);
      if (timeline) panel.append(timeline);
      else panel.append(disclosure(view, 'stages', 'Этапы', stages(view, view.stages.map((_, index) => index))));
      return panel;
    }
    card.append(el('span', 'label', 'Сейчас'), el('h3', 'card-title', stageTitle(view)));
    const message = progress.waiting || (progress.detail !== view.stages[progress.current] ? progress.detail : '');
    if (message) {
      const line = el('p', 'card-line');
      line.append(badge(state), document.createTextNode(message));
      card.append(line);
    }
    const segments = el('div', 'segments');
    for (const index of mainStages) {
      const segment = el('span', 'segment');
      segment.dataset.state = stateOfStage(progress, index);
      segment.title = stageTitle(view, index, null);
      segments.append(segment);
    }
    segments.setAttribute('aria-hidden', 'true');
    card.append(segments);
    const lead = view.roles.find((role) => role.id === progress.role);
    const assignment = lead && view.choices?.[lead.id];
    if (assignment) card.append(el('small', 'card-person', [lead.label, providerName(assignment.harness), assignment.model, effortName(assignment.thinking)].join(' · ')));
    panel.append(card);
    if (progress.rework) {
      const { from, reason, remarks, blocking } = progress.rework;
      const rework = el('div', 'rework');
      const amounts = [remarks !== null && 'Замечаний: ' + remarks, blocking !== null && 'Блокирующих: ' + blocking].filter(Boolean);
      rework.append(badge('rework'), el('div', '', [reason || 'Возврат с этапа «' + view.stages[from] + '»', amounts.join(' · ')].filter(Boolean).join(' · ')));
      panel.append(rework);
    }
    const phase = el('section', 'section');
    phase.append(el('h3', 'label', 'Этапы'));
    const compact = [...new Set([...mainStages, progress.current, progress.rework?.from])]
      .filter(Number.isInteger).sort((a, b) => a - b);
    phase.append(stages(view, compact));
    const others = view.stages.map((_, index) => index).filter((index) => !compact.includes(index));
    if (others.length) phase.append(disclosure(view, 'other-stages', 'Остальные этапы', stages(view, others)));
    panel.append(phase);
    const team = renderTeam(view);
    if (team) panel.append(team);
    const timeline = history(view);
    if (timeline) panel.append(timeline);
    return panel;
  }

  function setup(view, coordinateThread) {
    const form = el('form', 'setup');
    const labels = el('header', 'setup-label');
    labels.append(el('h3', 'label', 'Команда'), el('span', 'muted', view.roles.length + ' роли'));
    const roster = el('div', 'roster');
    const footer = el('footer', 'footer');
    const save = el('button', 'save', 'Сохранить состав');
    save.type = 'submit';
    save.disabled = true;
    const feedback = el('p', 'feedback muted', 'Получаем каталог Codex Host…');
    feedback.setAttribute('role', 'status');
    footer.append(save, feedback);
    form.append(labels, roster, footer);

    const params = { thread: coordinateThread, runId: view.runId };
    const assignments = new Map(view.roles.map((role) => [role.id, { ...role, value: null, info: null, busy: true, request: 0 }]));
    const baselines = new Map();
    const availability = new Map();
    let providers = [];
    let editing = view.roles[0]?.id;
    let menu = '';
    let searchQuery = '';
    let focus = '';
    let saving = false;
    let persisted = Boolean(view.choices);
    const live = () => active() && root.contains(form) && thread === coordinateThread;
    const defaultFeedback = () => {
      feedback.textContent = persisted ? 'Состав сохранён. Подтверди старт в чате.' : 'Подтверждение старта — в чате координатора.';
      feedback.dataset.state = persisted ? 'done' : '';
    };

    function updateSave() {
      const ready = [...assignments.values()].every((role) => role.value && role.info && !role.busy);
      const dirty = [...assignments.values()].some((role) => choicesKey(role.value) !== baselines.get(role.id));
      save.disabled = saving || !ready || (persisted && !dirty);
      save.textContent = saving ? 'Сохраняем…' : 'Сохранить состав';
    }

    function pick(model, previous, choicesBefore, info, keepDefault) {
      const options = model?.thinking ?? [];
      if (previous && options.includes(previous)) return previous;
      if (previous && choicesBefore?.includes(previous)) {
        const lower = choicesBefore.slice(0, choicesBefore.indexOf(previous)).reverse().find((level) => options.includes(level));
        if (lower) return lower;
      }
      if (keepDefault && options.includes(info.defaultThinking)) return info.defaultThinking;
      return '';
    }

    async function selectProvider(role, harness, restore = null) {
      if (!harness) return;
      const revision = ++role.request;
      const prior = role.value;
      role.busy = true;
      role.notice = '';
      draw();
      try {
        const info = await api.backend.invoke('models', { ...params, harness });
        if (!live() || revision !== role.request) return;
        availability.set(harness, Boolean(info.ready && info.models.length));
        if (!availability.get(harness)) {
          role.notice = providerName(harness) + ' недоступен. Проверь подключение в Host.';
          return;
        }
        const model = info.models.find((item) => item.id === (restore?.model || info.defaultModel)) ?? info.models[0];
        const exact = restore?.model === model.id;
        role.info = info;
        role.value = { harness, model: model.id, thinking: exact && !restore.thinking
          ? '' : pick(model, exact ? restore.thinking : '', null, info, true) };
        if (!baselines.has(role.id)) baselines.set(role.id, choicesKey(role.value));
        if (prior && prior.harness !== harness) {
          role.undo = restore ? null : prior;
          role.notice = restore ? 'Назначение восстановлено.' : 'Модель и уровень выбраны по умолчанию для ' + providerName(harness) + '.';
        }
      } catch {
        if (live() && revision === role.request) role.notice = 'Каталог моделей недоступен. Попробуй снова.';
      } finally {
        if (live() && revision === role.request) {
          role.busy = false;
          draw();
        }
      }
    }

    function chooser(role, kind, label, displayed, options, onSelect, subtitle = '', disabled = false) {
      const key = role.id + '/' + kind;
      const block = el('div', 'field');
      block.append(el('span', 'field-label', label));
      const trigger = button('picker' + (subtitle ? ' two-line' : ''), null);
      const fieldId = 'bf-options-' + role.id + '-' + kind;
      trigger.setAttribute('aria-label', role.label + ' · ' + label + ' · ' + displayed);
      trigger.setAttribute('aria-expanded', String(menu === key));
      trigger.setAttribute('aria-controls', fieldId);
      trigger.dataset.focus = key;
      trigger.disabled = disabled;
      const value = el('span', 'picker-value');
      value.append(el('span', '', displayed));
      if (subtitle) value.append(el('code', 'model-id', subtitle));
      trigger.append(value, el('span', 'chevron', '⌄'));
      trigger.addEventListener('click', () => {
        menu = menu === key ? '' : key;
        searchQuery = '';
        focus = menu ? key + '/first' : key;
        draw();
      });
      block.append(trigger);
      if (menu !== key || disabled) return block;
      const flyout = el('div', 'flyout');
      flyout.id = fieldId;
      flyout.setAttribute('role', 'group');
      flyout.setAttribute('aria-label', label);
      const list = el('div', 'items');
      let search = null;
      if (kind === 'model' && options.length >= 8) {
        search = el('input', 'search');
        search.type = 'search';
        search.placeholder = 'Найти модель';
        search.value = searchQuery;
        search.setAttribute('aria-label', 'Найти модель');
        search.dataset.focus = key + '/first';
        flyout.append(search);
      }
      flyout.append(list);
      function filter() {
        list.replaceChildren();
        const query = (search?.value ?? '').trim().toLocaleLowerCase();
        const matches = options.filter((entry) => [entry.label, entry.value, entry.subtitle].filter(Boolean)
          .join(' ').toLocaleLowerCase().includes(query));
        if (!matches.length) list.append(el('p', 'muted empty', 'Ничего не найдено'));
        let group = null;
        matches.forEach((entry, index) => {
          if (entry.group && entry.group !== group) list.append(el('div', 'list-group', entry.group));
          group = entry.group;
          const option = button('option', null);
          option.disabled = Boolean(entry.disabled);
          option.setAttribute('aria-pressed', String(Boolean(entry.selected)));
          if (!search && index === matches.findIndex((candidate) => !candidate.disabled)) option.dataset.focus = key + '/first';
          const copy = el('span', 'picker-value');
          copy.append(el('span', '', entry.label));
          if (entry.subtitle) copy.append(el(kind === 'model' ? 'code' : 'small', 'model-id', entry.subtitle));
          option.append(copy);
          if (entry.selected) option.append(el('span', 'option-check', '✓'));
          option.addEventListener('click', () => {
            menu = '';
            searchQuery = '';
            focus = key;
            onSelect(entry.value);
            draw();
          });
          list.append(option);
        });
      }
      search?.addEventListener('input', () => { searchQuery = search.value; filter(); });
      filter();
      flyout.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        menu = '';
        searchQuery = '';
        focus = key;
        draw();
      });
      block.append(flyout);
      return block;
    }

    function draw() {
      if (!live()) return;
      const focused = focus || (roster.contains(document.activeElement) ? document.activeElement.dataset.focus : '');
      roster.replaceChildren();
      for (const role of assignments.values()) {
        const { value, info } = role;
        const model = info?.models.find((item) => item.id === value?.model);
        const open = editing === role.id;
        const row = el('section', 'role');
        row.dataset.open = String(open);
        const rowButton = button('role-toggle', null);
        rowButton.dataset.focus = role.id + '/role';
        rowButton.setAttribute('aria-expanded', String(open));
        const name = el('span', 'role-name', role.label);
        if (value && choicesKey(value) !== baselines.get(role.id)) name.append(el('small', 'changed', '· изменено'));
        rowButton.append(name, el('span', 'chevron', open ? '⌃' : '⌄'));
        rowButton.addEventListener('click', () => {
          editing = role.id;
          menu = '';
          searchQuery = '';
          focus = role.id + '/role';
          draw();
        });
        row.append(rowButton);
        if (!open) {
          const compact = el('div', 'role-summary');
          compact.append(el('span', 'provider-tag', providerName(value?.harness)),
            el('span', 'summary-model', model?.label || value?.model || 'Модель не выбрана'),
            el('small', 'muted', value ? effortName(value.thinking, Boolean(model?.thinking.length)) : ''));
          row.append(compact);
        } else {
          const editor = el('div', 'editor');
          const levels = model?.thinking ?? [];
          editor.append(chooser(role, 'provider', 'Провайдер', role.busy ? 'Подключаем…' : providerName(value?.harness),
            providers.map((id) => ({
              value: id, label: providerName(id), selected: value?.harness === id,
              disabled: availability.get(id) === false, subtitle: availability.get(id) === false ? 'Недоступен в Host' : '',
            })), (id) => { if (id !== value?.harness) void selectProvider(role, id); }, '', role.busy || !providers.length));
          const modelOptions = [...(info?.models ?? [])].sort((a, b) => Number(a.local) - Number(b.local));
          editor.append(chooser(role, 'model', 'Модель', model?.label || value?.model || 'Модель не выбрана',
            modelOptions.map((entry) => ({ value: entry.id, label: entry.label || entry.id, subtitle: entry.id,
              selected: value?.model === entry.id, group: entry.local ? 'Локальные · Ollama' : 'Облачные' })),
            (id) => {
              const next = info.models.find((item) => item.id === id);
              const thinking = pick(next, value.thinking, model?.thinking, info, true);
              role.notice = value.thinking && thinking !== value.thinking
                ? 'Для новой модели выбран уровень «' + effortName(thinking, Boolean(next.thinking.length)) + '».' : '';
              role.value = { ...value, model: id, thinking };
            }, value?.model, role.busy || !info));
          const levelOptions = ['', ...levels].map((level) => ({
            value: level, label: effortName(level), selected: value?.thinking === level,
          }));
          const effort = chooser(role, 'effort', 'Уровень рассуждений', effortName(value?.thinking, Boolean(levels.length)),
            levelOptions, (level) => { role.value = { ...value, thinking: level }; role.notice = ''; }, '', role.busy || !levels.length);
          if (levels.length) {
            const meter = el('span', 'meter');
            meter.setAttribute('aria-hidden', 'true');
            const count = levels.indexOf(value?.thinking || info.defaultThinking) + 1;
            levels.forEach((_, index) => {
              const mark = el('i');
              if (index < count) mark.dataset.fill = 'true';
              meter.append(mark);
            });
            effort.querySelector('.bf-picker').prepend(meter);
          }
          editor.append(effort);
          if (role.notice) editor.append(el('p', 'feedback muted', role.notice));
          if (role.undo) {
            const undo = button('undo', 'Вернуть ' + providerName(role.undo.harness));
            undo.addEventListener('click', () => {
              const prior = role.undo;
              role.undo = null;
              void selectProvider(role, prior.harness, prior);
            });
            editor.append(undo);
          }
          row.append(editor);
        }
        roster.append(row);
      }
      updateSave();
      if (focused) {
        const target = [...roster.querySelectorAll('[data-focus]')].find((node) => node.dataset.focus === focused);
        target?.focus({ preventScroll: true });
        focus = '';
      }
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      saving = true;
      updateSave();
      try {
        const choices = Object.fromEntries([...assignments].map(([id, role]) => [id, role.value]));
        await api.backend.invoke('save', { ...params, choices });
        if (!live()) return;
        for (const [id, choice] of Object.entries(choices)) baselines.set(id, choicesKey(choice));
        persisted = true;
        defaultFeedback();
      } catch (error) {
        if (live()) {
          feedback.textContent = String(error?.message || 'Не удалось сохранить состав');
          feedback.dataset.state = 'error';
        }
      } finally {
        saving = false;
        draw();
      }
    });

    queueMicrotask(async () => {
      try {
        providers = await api.backend.invoke('catalog', params);
        if (!live()) return;
        if (!providers.length) throw new Error('Список провайдеров пуст');
        defaultFeedback();
        for (const role of assignments.values()) {
          const choice = (view.choices || view.suggestions)?.[role.id];
          const candidate = providers.includes(choice?.harness) ? choice.harness : providers.includes('codex') ? 'codex' : providers[0];
          void selectProvider(role, candidate, choice?.harness === candidate ? choice : null);
        }
      } catch (error) {
        if (live()) {
          feedback.textContent = String(error?.message || 'Каталог недоступен');
          feedback.dataset.state = 'error';
        }
      }
    });
    return form;
  }

  function render() {
    root.replaceChildren();
    heading = detail = toggle = undefined;
    if (!view) {
      detach();
      return;
    }
    if (renderOverride?.(root, view, dock)) {
      dock();
      return;
    }
    heading = button('heading', null);
    detail = el('div', 'body');
    toggle = el('span', 'toggle');
    toggle.setAttribute('aria-hidden', 'true');
    const text = el('span', 'heading-copy');
    const state = statusOf(view.progress);
    const terminal = state === 'done' || state === 'stopped';
    const label = !view.started ? 'Настройка команды' : terminal ? terminalTitle(view.progress) : stageTitle(view);
    text.append(el('strong', 'title', view.title), el('span', 'headline', label));
    heading.append(badge(state), text, toggle);
    heading.addEventListener('click', () => {
      expanded.set(view.runId, detail.hidden);
      applyExpanded();
    });
    detail.append(view.started ? renderProgress(view) : setup(view, thread));
    root.append(heading, detail);
    dock();
    applyExpanded();
  }

  async function refresh() {
    if (!active()) return;
    const nextThread = getThread();
    if (thread !== nextThread) {
      thread = nextThread;
      view = null;
      lastView = '';
      pending = null;
      render();
    }
    if (!thread) return;
    dock();
    if (pending) return;
    const request = {};
    pending = request;
    try {
      const next = await api.backend.invoke('panel', { thread: nextThread, ...(renderOverride ? { crew: true } : {}) });
      if (!active() || pending !== request || nextThread !== getThread()) return;
      const key = JSON.stringify(next);
      if (lastView !== key) {
        view = next;
        lastView = key;
        render();
      }
    } catch {
      // Retry when the backend is ready.
    } finally {
      if (pending === request) pending = null;
    }
  }

  const stopWatching = observeThread(() => void refresh());
  const stopObservingLayout = observeLayout?.(dock);
  const interval = setInterval(() => void refresh(), 1400);
  void refresh();
  return () => {
    disposed = true;
    clearInterval(interval);
    stopWatching?.();
    stopObservingLayout?.();
    detach();
  };
}
