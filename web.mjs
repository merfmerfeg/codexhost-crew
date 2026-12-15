import { activatePanel } from './panel.mjs';
import { activateLauncher } from './launcher.mjs';
import { renderCrewPanel } from './crew-panel.mjs';
import { showCrewMessages } from './crew-messages.mjs';

export function activate(api) {
  if (!api.session) return;

  const tabs = api.rightSidebar?.registerTab ? activateCrewTabs(api) : null;
  const stopPanel = tabs ? tabs.dispose : activateLegacyPanel(api);
  const stopLauncher = api.navigate?.openThread ? activateLauncher(api, tabs?.afterLaunch) : null;
  const stopMessages = showCrewMessages(api);
  return () => {
    stopMessages();
    stopLauncher?.();
    stopPanel();
  };
}

const crewTabId = 'crew';
const sidebarSeenKey = (thread) => 'crew.sidebar-seen.' + thread;
const localThread = (session) => session && !session.isBlank && !session.isRemote ? session.id : null;

function activateCrewTabs(api) {
  const seen = new Set();
  let previousThread;
  let launchedThread;
  let disposed = false;

  function hasOpened(thread) {
    if (seen.has(thread)) return true;
    try { return localStorage.getItem(sidebarSeenKey(thread)) === '1'; } catch { return false; }
  }

  function rememberOpening(thread) {
    if (seen.has(thread)) return;
    seen.add(thread);
    try { localStorage.setItem(sidebarSeenKey(thread), '1'); } catch { /* Use in-memory state. */ }
  }

  function open(thread) {
    if (disposed || api.signal.aborted || localThread(api.session.getActive()) !== thread) return false;
    if (hasOpened(thread)) return true;
    if (!api.rightSidebar.openTab(crewTabId)) return false;
    // On subsequent visits Host restores the user's per-chat layout, including a closed Crew tab.
    rememberOpening(thread);
    return true;
  }

  function refresh(session) {
    const thread = localThread(session);
    if (thread && thread === launchedThread && open(thread)) launchedThread = undefined;
    if (thread === previousThread) return;
    previousThread = thread;
    if (!thread || hasOpened(thread)) return;
    void api.backend.invoke('hasRun', { thread }).then((exists) => {
      if (exists && !open(thread) && previousThread === thread) previousThread = undefined;
    }).catch(() => {
      if (previousThread === thread) previousThread = undefined;
    });
  }

  const stopTab = registerCrewTab(api, rememberOpening);
  const stopWatching = api.session.onChange(refresh);
  refresh(api.session.getActive());
  return {
    afterLaunch(thread) {
      if (!open(thread)) launchedThread = thread;
    },
    dispose() {
      disposed = true;
      stopWatching();
      stopTab();
    },
  };
}

function registerCrewTab(api, rememberOpening) {
  return api.rightSidebar.registerTab({
    id: crewTabId,
    title: 'Crew',
    description: 'Run progress, stages, and team',
    icon: api.assets.url('assets/crew-icon.png'),
    pinInStrip: true,
    render(container, context) {
      const frame = document.createElement('div');
      frame.className = 'cc-workspace';
      const empty = document.createElement('p');
      empty.className = 'cc-workspace-empty';
      empty.textContent = 'Crew progress appears here in a coordinator chat.';
      frame.append(empty);
      container.append(frame);

      const stop = activatePanel({ ...api, signal: context.signal }, {
        getThread() {
          return localThread(context.session);
        },
        observeThread: (refresh) => context.onSessionChange(refresh),
        renderOverride(root, view) {
          rememberOpening(context.sessionId);
          root.onclick = null;
          if (!view.crew && !view.started) {
            root.className = 'bf-root';
            return false;
          }
          root.className = 'crew-surface crew-progress';
          renderCrewPanel(root, view, api, { mode: 'sidebar' });
          return true;
        },
        mount(root) {
          if (root.parentElement !== frame) frame.append(root);
          return 'summary';
        },
      });
      return () => {
        stop();
        frame.remove();
      };
    },
  });
}

function activateLegacyPanel(api) {
  let slot;
  let placement;
  let conversation;
  let composer;
  let resizeObserver;
  let crewView;
  let refreshPlacement;
  let repaint = false;
  let preferredWidth = 360;
  const layouts = new Map();

  function releaseSlot() {
    slot?.dispose();
    slot = undefined;
    placement = undefined;
  }

  function unmount() {
    releaseSlot();
    resizeObserver?.disconnect();
    conversation?.style.removeProperty('--cc-rail-width');
    conversation = undefined;
    composer = undefined;
  }

  function attachResizeHandle(container) {
    const grip = document.createElement('div');
    grip.className = 'cc-resize-grip';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-label', 'Resize Crew panel');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-valuemin', '320');
    grip.setAttribute('aria-valuemax', '480');
    grip.tabIndex = 0;
    let drag;
    grip.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      grip.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, width: container.getBoundingClientRect().width };
    });
    grip.addEventListener('pointermove', (event) => {
      if (drag) resize(drag.width + drag.x - event.clientX);
    });
    grip.addEventListener('lostpointercapture', () => { drag = null; });
    grip.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      resize(container.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 16 : -16));
    });
    container.append(grip);
  }

  function resize(width) {
    preferredWidth = Math.min(480, Math.max(320, Math.round(width)));
    refreshPlacement?.();
  }

  const stopPanel = activatePanel(api, {
    getThread: () => localThread(api.session.getActive()),
    observeThread: (refresh) => api.session.onChange(refresh),
    observeLayout(update) {
      resizeObserver = new ResizeObserver(update);
      return () => resizeObserver.disconnect();
    },
    renderOverride(root, view, update) {
      crewView = view.crew || view.started ? view : null;
      refreshPlacement = update;
      root.className = crewView ? 'crew-surface crew-progress' : 'bf-root';
      root.onclick = null;
      root.setAttribute('aria-label', 'Crew');
      repaint = true;
      return Boolean(crewView);
    },
    mount(root) {
      const current = document.querySelector('[data-cx-region="conversation"]');
      const card = current?.querySelector('[data-composer-card]');
      if (conversation !== current || composer !== card) {
        resizeObserver.disconnect();
        if (conversation !== current) {
          releaseSlot();
          conversation?.style.removeProperty('--cc-rail-width');
        }
        conversation = current;
        composer = card;
        if (conversation) resizeObserver.observe(conversation, { box: 'border-box' });
        if (composer) resizeObserver.observe(composer, { box: 'border-box' });
      }
      if (crewView && !conversation) return null;
      const width = conversation?.getBoundingClientRect().width ?? 0;
      const layout = crewView ? (layouts.get(crewView.runId) ?? {}) : {};
      const canExpand = width >= 840;
      const mode = crewView ? (canExpand && !layout.collapsed ? 'rail' : 'strip') : 'composer';
      if (placement !== mode || !slot?.container.isConnected) {
        releaseSlot();
        slot = mode === 'composer' ? api.dom.mount('composer-dock') : api.dom.mount(conversation);
        if (!slot) return null;
        placement = mode;
        if (mode === 'rail') {
          slot.container.classList.add('cc-rail-mount');
          attachResizeHandle(slot.container);
        } else if (mode === 'strip') {
          slot.container.classList.add('cc-strip-mount');
          const header = conversation.querySelector(':scope > [data-cx-region="topbar"]');
          if (header) header.after(slot.container);
          else conversation.prepend(slot.container);
        }
        repaint = true;
      }
      if (mode === 'rail') {
        const rail = Math.min(preferredWidth, width - 520);
        const value = rail + 'px';
        if (conversation.style.getPropertyValue('--cc-rail-width') !== value) conversation.style.setProperty('--cc-rail-width', value);
        slot.container.querySelector('.cc-resize-grip').setAttribute('aria-valuenow', String(Math.round(rail)));
      } else conversation?.style.removeProperty('--cc-rail-width');
      if (root.parentElement !== slot.container) slot.container.append(root);
      if (crewView && repaint) {
        const runId = crewView.runId;
        root.dataset.crewLayout = mode;
        renderCrewPanel(root, crewView, api, { mode, opened: layout.opened, canExpand, change(action) {
          const next = action === 'collapse' ? { collapsed: true, opened: false }
            : action === 'rail' ? {} : { ...layout, opened: !layout.opened };
          layouts.set(runId, next);
          repaint = true;
          updateSlot();
        } });
        repaint = false;
      }
      if (mode === 'strip' && layout.opened && composer) {
        const limit = composer.getBoundingClientRect().top - slot.container.getBoundingClientRect().bottom - 8;
        root.style.setProperty('--cc-sheet-height', Math.max(0, Math.floor(limit)) + 'px');
      }
      return mode;
    },
    unmount,
  });
  function updateSlot() { refreshPlacement?.(); }
  return stopPanel;
}
