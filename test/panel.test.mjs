import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkedChoices, parseJournal, progressSnapshot, progressView, readProgress, roles, selectedChoices, threadId, writeJson } from '../state.mjs';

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
