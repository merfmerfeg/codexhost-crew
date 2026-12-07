import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { crewSteps, crewTitlePrefix } from './crew-model.mjs';

export function startsCrewDevelopment(plan, snapshot, previous) {
  if (snapshot.kind !== 'running') return false;
  if (snapshot.step === 'subfeatures' && plan.subfeatureCoordinators) return previous?.step !== 'subfeatures';
  const steps = crewSteps(plan);
  const startsAt = plan.stages.some(({ id }) => id === 'development') ? 'development' : steps[0]?.id;
  const keys = new Set(steps.filter(({ id }) => id === startsAt).map(({ key }) => key));
  return keys.has(snapshot.step) && !previous?.history?.some(({ kind, step }) => kind === 'running' && keys.has(step));
}

async function readDescriptor(directory, name) {
  try {
    const file = await open(path.join(directory, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 4096 || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
        return null;
      }
      const service = JSON.parse(await file.readFile('utf8'));
      if (service?.version !== 1 || service.owner !== 'service' || !Number.isSafeInteger(service.pid) || service.pid <= 0
        || !Number.isInteger(service.port) || service.port < 1 || service.port > 65535
        || typeof service.token !== 'string' || !/^[a-f\d]{64}$/.test(service.token) || !Number.isFinite(service.startedAt)) {
        return null;
      }
      process.kill(service.pid, 0);
      return service;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

// Use the same authenticated local client channel as the Host's Web client.
async function localHost(dataDir) {
  const directory = path.resolve(dataDir, '..', '..', 'client-hosts');
  const files = await readdir(directory, { withFileTypes: true });
  const descriptors = await Promise.all(files.filter((file) => file.isFile() && /^host-\d+(?:-[a-f\d-]+)?\.json$/u.test(file.name))
    .map(({ name }) => readDescriptor(directory, name)));
  const service = descriptors.filter(Boolean).sort((first, second) => second.startedAt - first.startedAt)[0];
  if (!service) return null;
  return async (method, params, timeout = 2000) => {
    const response = await fetch('http://127.0.0.1:' + service.port + '/v1/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + service.token, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error('The local Host client channel is unavailable.');
    const reply = await response.json();
    if (reply.error || !Object.hasOwn(reply, 'result')) throw new Error('The local Host could not update the title.');
    return reply.result;
  };
}

export async function refineCrewTitle(dataDir, threadId, feature, confirmedScope) {
  try {
    const request = await localHost(dataDir);
    if (!request) return null;
    const { crew, workspace } = feature;
    const provisional = crewTitlePrefix + crew.name;
    const read = async () => (await request('thread/read', { threadId, includeTurns: false }))?.thread?.name;
    if (await read() !== provisional) return null;
    const agreed = typeof confirmedScope === 'string' ? confirmedScope.trim().slice(0, 900) : '';
    const subfeatures = crew.subfeatures.join(' · ').slice(0, 400);
    const prompt = [agreed || crew.description, subfeatures].filter(Boolean).join('\n').slice(0, 2000).trim();
    const response = await request('codexhost/thread/title/generate', { prompt, cwd: workspace }, 10_000);
    const title = typeof response === 'string' ? response.trim() : '';
    if (!title || title.length > 60 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(title) || crewTitlePrefix + title === provisional || await read() !== provisional) {
      return null;
    }
    await request('thread/name/set', { threadId, name: crewTitlePrefix + title });
    return title;
  } catch {
    return null;
  }
}
