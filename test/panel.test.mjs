import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { crewHarnessIcon, crewIcon } from '../crew-icons.mjs';
import { crewMessage, incomingMessages } from '../crew-messages.mjs';
import { checkedChoices, parseJournal, progressSnapshot, progressView, readProgress, roles, selectedChoices, threadId, writeJson } from '../state.mjs';

import { activate as activateWeb } from '../web.mjs';

test('Crew renders harness images served by CodexHost without accepting external image URLs', () => {
  const page = 'http://127.0.0.1:4400/host/';
  const codex = 'http://127.0.0.1:4400/host/harness-icons/codex';
  assert.equal(crewHarnessIcon({ icon: codex }, page), '<img alt="" src="' + codex + '">');
  assert.equal(crewHarnessIcon({ icon: 'harness-icons/claude-code' }, page),
    '<img alt="" src="http://127.0.0.1:4400/host/harness-icons/claude-code">');
  const inline = 'data:image/png;base64,AA==';
  assert.equal(crewHarnessIcon({ icon: inline }, page), '<img alt="" src="' + inline + '">');
  assert.equal(crewHarnessIcon({ icon: 'https://example.com/harness-icons/claude-code' }, page), crewIcon('terminal'));
  assert.equal(crewHarnessIcon({ icon: 'javascript:alert(1)' }, page), crewIcon('terminal'));
});

test('Crew uses its active progress color for the stage marker ring and center', () => {
  const marker = crewIcon('active');
  assert.match(marker, /stroke="var\(--crew-progress-active\)"/);
  assert.match(marker, /fill="var\(--crew-progress-active\)"/);
});

test('Crew shows explicit notes and attributes each message of a combined Host mailbox delivery', () => {
  const body = 'Proposal\n\nSee https://example.com/report.';
  const direct = crewMessage('fixture-coordinator', body);
  assert.equal(incomingMessages('A normal user message'), null);
  assert.throws(() => crewMessage('invalid/thread', body), /sending thread/);
  assert.equal(incomingMessages(direct).entries[0].thread, 'fixture-coordinator');
  const tail = "[codexhost thread watch] Read each Thread's result, then continue your task:\n- [Tester](thread://tester): completed";
  const batch = [
    '[codexhost mailbox] Messages sent to you while you were busy, oldest first:',
    '--- From [Coordinator](thread://fixture-coordinator), sent 3s ago ---\n' + direct,
    '--- From [Reviewer](thread://fixture-reviewer), sent 2s ago ---\nPlease review the last commit.',
    tail,
  ].join('\n\n');
  const parsed = incomingMessages(batch);
  assert.deepEqual(parsed.entries.map(({ thread, title }) => [thread, title]), [
    ['fixture-coordinator', 'Coordinator'], ['fixture-reviewer', 'Reviewer'],
  ]);
  assert.deepEqual(parsed.entries.map(({ start, end }) => batch.slice(start, end).trim()), [body, 'Please review the last commit.']);
  assert.equal(batch.slice(parsed.tail.start, parsed.tail.end), tail);
  assert.equal(incomingMessages(tail), null);
});

test('Crew opens only for the active coordinator and respects a closed tab on later visits', async () => {
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } });
  const delayed = Promise.withResolvers();
  const requested = [];
  const opened = [];
  let session = { id: 'crew-finished' };
  let listener;
  let available = true;
  const api = {
    signal: new AbortController().signal,
    assets: { url: (name) => name },
    session: { getActive: () => session, onChange(callback) {
      listener = callback;
      return () => { listener = undefined; };
    } },
    rightSidebar: {
      registerTab: () => () => {},
      openTab(id) {
        assert.equal(id, 'crew');
        if (!available) return false;
        opened.push(session.id);
        return true;
      },
    },
    backend: { async invoke(method, { thread }) {
      assert.equal(method, 'hasRun');
      requested.push(thread);
      return thread === 'crew-delayed' ? delayed.promise : thread.startsWith('crew-');
    } },
  };
  const select = (next) => { session = next; listener?.(session); };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  let stop;
  try {
    stop = activateWeb(api);
    await flush();
    assert.deepEqual(opened, ['crew-finished']);
    select({ id: 'crew-delayed' });
    select({ id: 'normal-chat' });
    delayed.resolve(true);
    await flush();
    assert.deepEqual(opened, ['crew-finished']);
    assert.deepEqual(requested, ['crew-finished', 'crew-delayed', 'normal-chat']);

    // Simulate the user having closed the native tab. No second open is sent on re-entry.
    select({ id: 'crew-finished' });
    select({ id: 'crew-remote', isRemote: true });
    select({ id: 'crew-blank', isBlank: true });
    await flush();
    assert.deepEqual(opened, ['crew-finished']);
    assert.deepEqual(requested, ['crew-finished', 'crew-delayed', 'normal-chat']);

    available = false;
    select({ id: 'crew-delayed' });
    await flush();
    available = true;
    select({ id: 'crew-delayed', running: true });
    await flush();
    assert.deepEqual(opened, ['crew-finished', 'crew-delayed']);

    stop();
    select({ id: 'crew-finished' });
    stop = activateWeb(api);
    await flush();
    assert.deepEqual(opened, ['crew-finished', 'crew-delayed']);
    assert.equal(requested.filter((thread) => thread === 'crew-finished').length, 1);
  } finally {
    stop?.();
    if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage);
    else delete globalThis.localStorage;
  }
});

test('a stage can be reopened without discarding completed later checks', () => {
  const progress = parseJournal('Текущий этап: 3. Правки, круг 2\nЗавершённые этапы: 0, 1, 2, 3, 4\nЖдём: разработчика');
  assert.deepEqual(progress, { current: 3, completed: [0, 1, 2, 4], finished: false, detail: 'Правки, круг 2', waiting: 'разработчика' });
});

test('a finished iteration can leave the release and cleanup pending', () => {
  const progress = parseJournal('Текущий этап: завершено\nЗавершённые этапы: 0, 1, 2, 3, 4, 5, 6, 7');
  assert.equal(progress.current, null);
  assert.equal(progress.finished, true);
  assert.deepEqual(progress.completed, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('older journals display the stages recorded before the current one or closure', () => {
  const events = '| 25.11.2026 | 1 | Разработчик | Отчёт |\n| 25.11.2026 | 2 | Архитектор | Проверка |';
  assert.deepEqual(parseJournal('Текущий этап — 2, проверка\n## События\n' + events).completed, [1]);
  const final = parseJournal('Итог — принят\n## События\n' + events + '\n| 26.11.2026 | Завершение | Координатор | Закрыл журнал |');
  assert.equal(final.finished, true);
  assert.deepEqual(final.completed, [1, 2]);
});

test('previous choices cannot bleed into a new iteration in the same chat', () => {
  const choices = checkedChoices(Object.fromEntries(roles.map(({ id }) => [id, { harness: 'codex', model: 'gpt-6.2-sol', thinking: 'high' }])));
  assert.deepEqual(selectedChoices({ runId: 'a' }, { runId: 'a', choices }), choices);
  assert.equal(selectedChoices({ runId: 'b' }, { runId: 'a', choices }), null);
  assert.throws(() => checkedChoices({ developer: choices.developer }));
  assert.throws(() => threadId('../someone-else'));
});

test('structured progress keeps rounds, rework, and a stable history on retries', () => {
  const first = progressSnapshot({ kind: 'running', stage: 4, round: 1, role: 'reviewer', completed: [0, 1, 2, 3] }, null, '2026-11-26T09:00:00Z');
  const input = { kind: 'running', stage: 3, round: 2, role: 'developer', completed: [0, 1, 2],
    rework: { from: 4, reason: 'Требуется правка', remarks: 3, blocking: 1 } };
  const next = progressSnapshot(input, first, '2026-11-26T09:12:00Z');
  const retry = progressSnapshot(input, next, '2026-11-26T09:13:00Z');
  const view = progressView(retry);
  assert.equal(view.current, 3);
  assert.equal(view.round, 2);
  assert.deepEqual(view.rework, { from: 4, reason: 'Требуется правка', remarks: 3, blocking: 1 });
  assert.equal(view.startedAt, '2026-11-26T09:00:00Z');
  assert.deepEqual(view.history.map(({ stage, round }) => [stage, round]), [[4, 1], [3, 2]]);
  assert.throws(() => progressSnapshot({ kind: 'running', stage: 42, completed: [] }));
});

test('panel prefers a valid JSON file and falls back when it is absent or invalid', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'crew-status-'));
  const journal = path.join(directory, 'status.md');
  const file = path.join(directory, 'status.json');
  try {
    await writeFile(journal, 'Текущий этап — 3, разработка\n## События\n| 10:32 | 2 | Архитектор | Проверено |');
    assert.equal((await readProgress(journal)).current, 3);
    await writeJson(file, progressSnapshot({ kind: 'done', completed: [0, 1, 2, 3, 4, 5, 6], summary: 'Принято',
      facts: [{ label: 'Тесты', value: '4/4' }] }, null, '2026-11-26T10:12:00Z'));
    const completed = await readProgress(journal);
    assert.equal(completed.finished, true);
    assert.equal(completed.endedAt, '2026-11-26T10:12:00Z');
    assert.deepEqual(completed.facts, [{ label: 'Тесты', value: '4/4' }]);
    await writeFile(file, '{');
    const fallback = await readProgress(journal);
    assert.equal(fallback.current, 3);
    assert.equal(fallback.invalid, true);
  } finally {
    for (const entry of [file, journal]) await unlink(entry).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(directory);
  }
});
