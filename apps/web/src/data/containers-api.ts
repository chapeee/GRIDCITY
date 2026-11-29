import type {
  ContainerAction,
  ContainerActionResult,
  ContainerDetails,
  ContainerLogs,
} from '@app/shared';

/** Container details, logs and actions: the server's /api/containers routes. */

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

const base = (hostId: string, name: string) =>
  `/api/containers/${encodeURIComponent(hostId)}/${encodeURIComponent(name)}`;

export const containersApi = {
  inspect: (hostId: string, name: string) =>
    request<{ details: ContainerDetails }>(`${base(hostId, name)}/inspect`).then((b) => b.details),
  logs: (hostId: string, name: string, tail: number, since: string | null) =>
    request<{ logs: ContainerLogs }>(
      `${base(hostId, name)}/logs?tail=${tail}${since ? `&since=${since}` : ''}`,
    ).then((b) => b.logs),
  act: (hostId: string, name: string, action: ContainerAction) =>
    request<{ result: ContainerActionResult }>(`${base(hostId, name)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }).then((b) => b.result),
};
