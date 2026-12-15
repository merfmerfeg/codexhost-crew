import { crewHarnessIcon, crewIcon } from './crew-icons.mjs';

const senderId = '[a-z\\d][a-z\\d_-]{0,119}';
const validSender = new RegExp('^' + senderId + '$', 'i');
const crewHeader = new RegExp('^\\[Crew message from (' + senderId + ')\\]\\r?\\n\\r?\\n', 'i');
const mailboxHeader = /^\[codexhost mailbox\] Messages sent to you while you were busy, oldest first:\r?\n\r?\n/;
const mailboxSender = new RegExp('^\\[([^\\]\\r\\n]+)\\]\\(thread:\\/\\/(' + senderId + ')\\)$', 'i');
const watchHeader = /\r?\n\r?\n\[codexhost thread watch\] Read each Thread's result, then continue your task:/;

export function crewMessage(from, body) {
  if (typeof from !== 'string' || !validSender.test(from)) throw new Error('A sending thread is required.');
  return '[Crew message from ' + from + ']\n\n' + body;
}

export function incomingMessages(text) {
  const direct = crewHeader.exec(text);
  if (direct && text.slice(direct[0].length).trim()) {
    return { entries: [{ thread: direct[1], start: direct[0].length, end: text.length }] };
  }
  const mailbox = mailboxHeader.exec(text);
  if (!mailbox) return null;
  const tail = watchHeader.exec(text);
  const end = tail?.index ?? text.length;
  const headers = [...text.slice(0, end).matchAll(/^--- From (.+), sent [^\r\n]+ ago ---\r?\n/gm)];
  if (headers[0]?.index !== mailbox[0].length) return null;
  const entries = headers.map((header, index) => {
    const sender = mailboxSender.exec(header[1]);
    const rawBody = header.index + header[0].length;
    const ownHeader = crewHeader.exec(text.slice(rawBody));
    const start = sender && ownHeader?.[1] === sender[2] ? rawBody + ownHeader[0].length : rawBody;
    const next = headers[index + 1]?.index;
    const separator = next === undefined ? null : /\r?\n\r?\n$/.exec(text.slice(start, next));
    return { thread: sender?.[2], title: sender?.[1] ?? header[1], start, end: next === undefined
      ? end : next - (separator?.[0].length ?? 0) };
  });
  return { entries, tail: tail ? { start: tail.index + tail[0].indexOf('['), end: text.length } : null };
}

// Reuse the displayed text and references from the Host bubble. The complete
// original remains in the transcript and in the Host's copy and edit actions.
function appendMessageBody(target, source, { start, end }) {
  if (end <= start) return;
  const range = document.createRange();
  const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.length;
    if (offset <= start && start < next) range.setStart(node, start - offset);
    if (offset < end && end <= next) {
      range.setEnd(node, end - offset);
      const originalButtons = [...source.querySelectorAll('button')].filter((button) => range.intersectsNode(button));
      const fragment = range.cloneContents();
      fragment.querySelectorAll('button').forEach((button, index) => {
        button.addEventListener('click', () => originalButtons[index]?.click());
      });
      target.append(fragment);
      return;
    }
    offset = next;
  }
}

export function showCrewMessages(api) {
  if (!api.navigate?.openThread || typeof document === 'undefined') return () => {};
  const mounted = new Map();
  const selector = '[data-chat-node-key] [class*="_userRow_"] [class*="_bubbleContent_"]';
  let nodes = {};
  let refreshTimer;
  let disposed = false;

  const create = (tag, className, text) => {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const identities = (entries) => entries.map(({ thread, title }) => {
    const source = thread ? nodes[thread] : null;
    return { title: source?.title || title || thread, harness: source?.harnessId };
  });
  function render(slot, source, parsed, senders) {
    const cards = parsed.entries.map((entry, index) => {
      const { title, harness } = senders[index];
      const card = create('section', 'cc-received-message');
      const heading = create('div', 'cc-received-sender');
      const icon = create('span', 'cc-provider-icon');
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = harness
        ? crewHarnessIcon(api.harnesses?.describe?.(harness), location.href)
        : crewIcon('crew');
      heading.append(icon, create('strong', 'cc-received-title', entry.thread ? title : title + ':'));
      if (entry.thread) {
        const action = create('span', 'cc-received-action');
        const open = create('button', 'cc-received-open', 'Open session');
        open.type = 'button';
        open.addEventListener('click', async () => {
          try { await api.navigate.openThread(entry.thread); }
          catch {
            if (!open.isConnected) return;
            open.textContent = 'Could not open session';
          }
        });
        action.append(open, create('span', 'cc-received-colon', ':'));
        heading.append(action);
      }
      const body = create('div', 'cc-received-body');
      appendMessageBody(body, source, entry);
      card.append(heading, body);
      return card;
    });
    if (parsed.tail) {
      const tail = create('div', 'cc-received-tail');
      appendMessageBody(tail, source, parsed.tail);
      cards.push(tail);
    }
    slot.container.replaceChildren(...cards);
  }
  function scan() {
    refreshTimer = undefined;
    const region = document.querySelector('[data-cx-region="conversation"]');
    const sources = new Set(region?.querySelectorAll(selector) ?? []);
    for (const [source, entry] of mounted) {
      if (sources.has(source) && entry.slot.container.isConnected) continue;
      entry.slot.dispose();
      mounted.delete(source);
    }
    for (const source of sources) {
      const text = source.textContent;
      const prior = mounted.get(source);
      const parsed = prior?.text === text ? prior.parsed : incomingMessages(text);
      if (!parsed) {
        prior?.slot.dispose();
        mounted.delete(source);
        continue;
      }
      const senders = identities(parsed.entries);
      const key = JSON.stringify(senders);
      if (prior?.text === text && prior.key === key) continue;
      const slot = prior?.slot ?? api.dom.mount(source.parentElement);
      if (!slot) continue;
      slot.container.classList.add('crew-surface', 'cc-received-mount');
      render(slot, source, parsed, senders);
      mounted.set(source, { slot, text, parsed, key });
    }
  }
  function schedule() {
    if (!disposed && !api.signal?.aborted && refreshTimer === undefined) refreshTimer = setTimeout(scan, 16);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  const stopTree = api.threads?.watchTree?.((snapshot) => {
    nodes = snapshot.nodes ?? {};
    schedule();
  });
  const stopSession = api.session?.onChange(schedule);
  schedule();
  return () => {
    disposed = true;
    observer.disconnect();
    stopSession?.();
    stopTree?.();
    clearTimeout(refreshTimer);
    for (const { slot } of mounted.values()) slot.dispose();
    mounted.clear();
  };
}
