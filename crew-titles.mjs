import { crewSteps, crewTitlePrefix } from './crew-model.mjs';
import { localHost } from './crew-host.mjs';
import { featureFiles, readJson, writeJson } from './state.mjs';

export function startsCrewDevelopment(plan, snapshot, previous) {
  if (snapshot.kind !== 'running') return false;
  if (snapshot.step === 'subfeatures' && plan.subfeatureCoordinators) return previous?.step !== 'subfeatures';
  const steps = crewSteps(plan);
  const startsAt = plan.stages.some(({ id }) => id === 'development') ? 'development' : steps[0]?.id;
  const keys = new Set(steps.filter(({ id }) => id === startsAt).map(({ key }) => key));
  return keys.has(snapshot.step) && !previous?.history?.some(({ kind, step }) => kind === 'running' && keys.has(step));
}

export async function refineCrewTitle(dataDir, threadId, feature, confirmedScope, { provisional = false } = {}) {
  try {
    const channel = await localHost(dataDir);
    if (!channel) return null;
    const { crew, workspace, runId } = feature;
    const files = featureFiles(dataDir, threadId);
    const fallback = crewTitlePrefix + crew.name;
    const read = async () => (await channel.request('thread/read', { threadId, includeTurns: false }))?.thread?.name;
    async function canRename() {
      const current = await read();
      if (provisional) return current === fallback && (await readJson(files.title))?.runId !== runId;
      if (current === fallback) return true;
      const initial = await readJson(files.launchTitle);
      return initial?.runId === runId && current === crewTitlePrefix + initial.title;
    }
    if (!await canRename()) return null;
    const agreed = typeof confirmedScope === 'string' ? confirmedScope.trim().slice(0, 900) : '';
    const subfeatures = crew.subfeatures.join(' · ').slice(0, 400);
    const prompt = [agreed || crew.description, subfeatures].filter(Boolean).join('\n').slice(0, 2000).trim();
    const response = await channel.request('codexhost/thread/title/generate', { prompt, cwd: workspace }, 10_000);
    const title = typeof response === 'string' ? response.trim() : '';
    if (!title || title.length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) || !await canRename()) {
      return null;
    }
    await channel.request('thread/name/set', { threadId, name: crewTitlePrefix + title });
    if (provisional) await writeJson(files.launchTitle, { runId, title });
    return title;
  } catch {
    return null;
  }
}
