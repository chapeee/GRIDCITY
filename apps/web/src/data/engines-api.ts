import { ENGINE_CATALOG, type EnginesView } from '@app/shared';
import { useServerLink } from './server-link';

/** The engine registry: /api/engines. */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: init?.method === 'POST' ? { 'content-type': 'application/json' } : undefined,
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `${path} failed (${response.status})`);
  return body;
}

const DEMO: EnginesView = { servers: [], catalog: [...ENGINE_CATALOG], demo: true };

export const enginesApi = {
  load: () =>
    useServerLink.getState().source !== 'server'
      ? Promise.resolve(DEMO)
      : request<EnginesView>('/api/engines'),
  check: (hostId?: string) =>
    request<EnginesView>('/api/engines/check', {
      method: 'POST',
      body: JSON.stringify(hostId ? { hostId } : {}),
    }),
};
