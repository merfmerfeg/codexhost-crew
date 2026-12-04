define({ activate(api) {
  const composer = '[data-above-composer-conversation-id]:not([data-environment-setup-content])';
  const summary = '[data-summary-panel-variant="summary"]';
  const activeMark = 'data-app-action-sidebar-thread-active';
  let rows = [];

  function visible(node) {
    return node.getClientRects().length > 0 && (!node.checkVisibility || node.checkVisibility({ visibilityProperty: true }));
  }

  function getThread() {
    const portals = [...document.querySelectorAll(composer)]
      .filter((node) => visible(node) || (node.classList.contains('empty:hidden') && node.parentElement && visible(node.parentElement)));
    const ids = new Set(portals.map((node) => node.getAttribute('data-above-composer-conversation-id')).filter(Boolean));
    if (ids.size === 1) return [...ids][0];
    return rows.find((row) => !row.hostId && row.element?.getAttribute(activeMark) === 'true')?.threadId ?? null;
  }

  function mount(root, thread) {
    const card = [...document.querySelectorAll(summary)].find(visible);
    const scroll = card?.querySelector(':scope > [class~="overflow-y-auto"]');
    // Use the native scrolling body, so the panel joins Outputs and Sources in their layout.
    const native = scroll?.firstElementChild ?? card;
    const portal = [...document.querySelectorAll(composer)]
      .find((node) => node.getAttribute('data-above-composer-conversation-id') === thread &&
        (visible(node) || (node.parentElement && visible(node.parentElement))));
    const parent = native ?? portal;
    if (!parent) return null;
    if (root.parentElement !== parent) api.dom.mount(root, parent);
    return native ? 'summary' : 'composer';
  }

  return activatePanel(api, {
    getThread,
    mount,
    observeThread(refresh) {
      return api.sidebar.observeRows((next) => {
        rows = next;
        refresh();
      });
    },
  });
} });
