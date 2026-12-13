import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const extensionId = 'big-feature-panel';
export const roles = [
  { id: 'developer', label: 'Разработчик / аналитик' },
  { id: 'architect', label: 'Архитектор' },
  { id: 'reviewer', label: 'Ревьюер' },
  { id: 'tester', label: 'Тестировщик' },
];
export const stages = [
  'Старт', 'Исследование и черновик', 'Проверка постановки', 'Разработка',
  'Ревью', 'Тестирование', 'Приёмка', 'Документация', 'Слияние и выпуск',
  'Уборка', 'Приёмка уборки',
];

export function threadId(value) {
  const id = typeof value === 'string' ? value.replace(/^codex:\/\/threads\//, '') : '';
  if (!/^[a-z\d][a-z\d_-]{0,119}$/i.test(id)) throw new Error('Local coordinator thread not found.');
  return id;
}

export async function readJson(file) {
  try {
    return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function featureFiles(dataDir, id) {
  const directory = path.join(dataDir, 'chats', threadId(id));
  return {
    feature: path.join(directory, 'feature.json'),
    launch: path.join(directory, 'coordinator-launch'),
    selection: path.join(directory, 'selection.json'),
    launchTitle: path.join(directory, 'crew-launch-title.json'),
    title: path.join(directory, 'crew-title.json'),
  };
}

export function crewLaunchDirectory(dataDir, requestId) {
  if (typeof requestId !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(requestId)) {
    throw new Error('Reopen the Crew launcher and try again.');
  }
  return path.join(dataDir, 'crew-launches', requestId.toLowerCase());
}

export function checkedChoices(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== roles.length) {
    throw new Error('Choose a model for every role.');
  }
  return Object.fromEntries(roles.map(({ id }) => {
    const { harness, model, thinking = '' } = value[id] ?? {};
    if (typeof harness !== 'string' || !/^[a-z\d][a-z\d-]{0,63}$/i.test(harness)
        || typeof model !== 'string' || !model.trim() || model.length > 200 || /[\r\n\0]/.test(model)
        || typeof thinking !== 'string' || thinking.length > 64 || /[\r\n\0]/.test(thinking)) {
      throw new Error('The team configuration is incomplete.');
    }
    return [id, { harness, model, thinking }];
  }));
}

export function selectedChoices(feature, selection) {
  return selection?.runId === feature.runId ? selection.choices : null;
}

export function parseJournal(markdown) {
  const summary = markdown.split(/^##\s/m, 1)[0].replaceAll('**', '');
  const stageLine = summary.match(/^Текущий этап\s*[:—–-]\s*(.*)$/mi)?.[1]?.trim() ?? '';
  const stageNumber = stageLine.match(/^(\d+)\b/);
  const number = stageNumber ? Number(stageNumber[1]) : -1;
  const current = number >= 0 && number < stages.length ? number : null;
  const explicit = summary.match(/^Заверш[её]нные этапы\s*[:—–-]\s*(.*)$/mi);
  const logged = [...markdown.matchAll(/^\|[^|\r\n]+\|\s*(\d+)\s*\|/gm)]
    .map((match) => Number(match[1])).filter((id) => id < stages.length);
  const finished = /^(?:фича\s+)?завершен[ао]?(?![\p{L}\p{N}])/iu.test(stageLine.replace(/ё/gi, 'е'))
    || (!explicit && /^\|[^|\r\n]+\|\s*Завершение\s*\|\s*Координатор\s*\|\s*Закрыл журнал/mi.test(markdown));
  const done = explicit ? (explicit[1].match(/\b\d+\b/g) ?? []).map(Number)
    : logged.filter((id) => finished || (current !== null && id < current));
  return {
    current: finished ? null : current,
    completed: [...new Set(done)].filter((id) => (finished || id !== current) && id < stages.length).sort((a, b) => a - b),
    finished,
    detail: stageLine.replace(/^\d+\s*[.,:—–-]?\s*/, '').slice(0, 160),
    waiting: (summary.match(/^Жд[её]м\s*[:—–-]\s*(.*)$/mi)?.[1]?.trim() ?? '').slice(0, 180),
  };
}

const shortText = (value, max = 240) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const stageId = (value) => Number.isInteger(value) && value >= 0 && value < stages.length;
const positive = (value) => Number.isInteger(value) && value > 0 ? value : null;
const nonnegative = (value) => Number.isInteger(value) && value >= 0 ? value : null;
const isoDate = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;

export function progressSnapshot(input, previous = null, time = new Date().toISOString()) {
  const kind = input?.kind;
  if (!['running', 'waiting', 'done', 'stopped'].includes(kind)) throw new Error('Invalid run state.');
  if (!Array.isArray(input.completed) || input.completed.some((stage) => !stageId(stage))) {
    throw new Error('Specify the completed stage numbers.');
  }
  const active = kind === 'running' || kind === 'waiting';
  if (active && !stageId(input.stage)) throw new Error('Specify the current stage from 0 through 10.');
  const current = active ? input.stage : null;
  const round = active ? positive(input.round) : null;
  const role = active && roles.some(({ id }) => id === input.role) ? input.role : null;
  const completed = [...new Set(input.completed)].filter((stage) => stage !== current).sort((a, b) => a - b);
  const detail = shortText(input.detail);
  const waiting = active ? shortText(input.waiting) : '';
  const from = input.rework?.from;
  const rework = active && stageId(from) ? {
    from, reason: shortText(input.rework.reason),
    remarks: nonnegative(input.rework.remarks), blocking: nonnegative(input.rework.blocking),
  } : null;
  const history = Array.isArray(previous?.history) ? previous.history.slice(-79) : [];
  const last = history.at(-1);
  const note = shortText(input.note);
  if (!last || last.kind !== kind || last.stage !== current || last.round !== round || (note && last.note !== note)) {
    history.push({ kind, stage: current, round, at: time, note });
  }
  const facts = Array.isArray(input.facts) ? input.facts.slice(0, 8).flatMap((fact) => {
    const label = shortText(fact?.label, 44), value = shortText(fact?.value, 100);
    return label && value ? [{ label, value }] : [];
  }) : [];
  return {
    version: 1, kind, current, round, role, completed, detail, waiting, rework,
    summary: shortText(input.summary, 1000), facts, history,
    startedAt: isoDate(previous?.startedAt) ?? time,
    endedAt: active ? null : (previous?.kind === kind ? isoDate(previous.endedAt) : null) ?? time,
  };
}

export function progressView(data) {
  if (data?.version !== 1) throw new Error('Unsupported status.json version.');
  const startedAt = isoDate(data.startedAt);
  if (!startedAt) throw new Error('status.json is missing the start time.');
  const normalized = progressSnapshot({ ...data, stage: data.current }, data, startedAt);
  const history = Array.isArray(data.history) ? data.history.slice(-80).flatMap((event) => {
    if (!['running', 'waiting', 'done', 'stopped'].includes(event?.kind) || !isoDate(event.at)) return [];
    return [{ kind: event.kind, stage: stageId(event.stage) ? event.stage : null, round: positive(event.round), at: event.at, note: shortText(event.note) }];
  }) : [];
  return { ...normalized, endedAt: isoDate(data.endedAt), history, finished: data.kind === 'done' };
}

const plainMarkdown = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*]/g, '');

export function legacyProgress(markdown) {
  const value = parseJournal(markdown);
  const round = value.detail.match(/круг\s+(\d+)/i)?.[1];
  const headline = markdown.split(/^##\s/m, 1)[0].match(/^Итог\s*[:—–-]\s*(.+)$/mi)?.[1];
  const history = [];
  for (const [, timestamp, stage, event] of markdown.matchAll(/^\|\s*([^|\r\n]+?)\s*\|\s*(\d+)\s*\|[^|\r\n]+\|\s*([^|\r\n]+?)\s*\|/gm)) {
    const index = Number(stage);
    if (!stageId(index) || history.at(-1)?.stage === index) continue;
    history.push({ stage: index, timeLabel: shortText(timestamp, 32), note: shortText(plainMarkdown(event)) });
  }
  return { ...value, kind: value.finished ? 'done' : value.waiting ? 'waiting' : 'running',
    round: round ? Number(round) : null, history: history.slice(-80), summary: headline ? shortText(plainMarkdown(headline), 1000) : '' };
}

export async function readProgress(journal) {
  const sibling = path.join(path.dirname(journal), 'status.json');
  let invalid = false;
  try {
    const data = await readJson(sibling);
    if (data) return progressView(data);
  } catch (error) {
    if (error.code) throw error;
    invalid = true;
  }
  try {
    return { ...legacyProgress(await readFile(journal, 'utf8')), invalid };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { missing: true, invalid };
  }
}
