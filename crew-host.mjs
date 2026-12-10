import { constants } from 'node:fs';
import { open, readdir } from 'node:fs/promises';
import path from 'node:path';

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
// Returns a channel with the RPC and snapshot endpoints, or null when no local
// Host is running for this data directory.
export async function localHost(dataDir) {
  const directory = path.resolve(dataDir, '..', '..', 'client-hosts');
  const files = await readdir(directory, { withFileTypes: true });
  const descriptors = await Promise.all(files.filter((file) => file.isFile() && /^host-\d+(?:-[a-f\d-]+)?\.json$/u.test(file.name))
    .map(({ name }) => readDescriptor(directory, name)));
  const service = descriptors.filter(Boolean).sort((first, second) => second.startedAt - first.startedAt)[0];
  if (!service) return null;
  const request = async (method, params, timeout = 2000) => {
    const response = await fetch('http://127.0.0.1:' + service.port + '/v1/rpc', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + service.token, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error('The local Host client channel is unavailable.');
    const reply = await response.json();
    if (reply.error) {
      const error = new Error(typeof reply.error.message === 'string' ? reply.error.message : 'The local Host rejected the request.');
      error.code = reply.error.code;
      throw error;
    }
    if (!Object.hasOwn(reply, 'result')) throw new Error('The local Host rejected the request.');
    return reply.result;
  };
  const snapshot = async (threadId, timeout = 2000) => {
    const response = await fetch('http://127.0.0.1:' + service.port + '/v1/snapshot', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + service.token, 'content-type': 'application/json' },
      body: JSON.stringify({ threadId }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error('The local Host client channel is unavailable.');
    const reply = await response.json();
    if (reply.error || !Object.hasOwn(reply, 'result')) throw new Error('The local Host could not read the thread snapshot.');
    return reply.result;
  };
  return { request, snapshot };
}
