import { crewSteps, crewTitlePrefix } from './crew-model.mjs';
import { localHost } from './crew-host.mjs';

export function startsCrewDevelopment(plan, snapshot, previous) {
  if (snapshot.kind !== 'running') return false;
  if (snapshot.step === 'subfeatures' && plan.subfeatureCoordinators) return previous?.step !== 'subfeatures';
  const steps = crewSteps(plan);
  const startsAt = plan.stages.some(({ id }) => id === 'development') ? 'development' : steps[0]?.id;
  const keys = new Set(steps.filter(({ id }) => id === startsAt).map(({ key }) => key));
  return keys.has(snapshot.step) && !previous?.history?.some(({ kind, step }) => kind === 'running' && keys.has(step));
}

export async function refineCrewTitle(dataDir, threadId, feature, confirmedScope) {
  try {
    const channel = await localHost(dataDir);
    if (!channel) return null;
    const { crew, workspace } = feature;
    const provisional = crewTitlePrefix + crew.name;
    const read = async () => (await channel.request('thread/read', { threadId, includeTurns: false }))?.thread?.name;
    if (await read() !== provisional) return null;
    const agreed = typeof confirmedScope === 'string' ? confirmedScope.trim().slice(0, 900) : '';
    const subfeatures = crew.subfeatures.join(' · ').slice(0, 400);
    const prompt = [agreed || crew.description, subfeatures].filter(Boolean).join('\n').slice(0, 2000).trim();
    const response = await channel.request('codexhost/thread/title/generate', { prompt, cwd: workspace }, 10_000);
    const title = typeof response === 'string' ? response.trim() : '';
    if (!title || title.length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) || crewTitlePrefix + title === provisional || await read() !== provisional) {
      return null;
    }
    await channel.request('thread/name/set', { threadId, name: crewTitlePrefix + title });
    return title;
  } catch {
    return null;
  }
}
