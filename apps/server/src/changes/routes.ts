import type { ChangesView } from '@app/shared';
import type { FastifyInstance } from 'fastify';

export interface ChangeRouteDeps {
  /** Null with demo data. */
  changes:
    ((since: number, until: number, hostId: string | null, limit: number) => ChangesView) | null;
}

const HOUR = 3_600_000;

/** What changed on the servers: GET /api/changes?hostId=&hours=24 (or since/until in ms). */
export function registerChangeRoutes(app: FastifyInstance, deps: ChangeRouteDeps): void {
  app.get<{
    Querystring: {
      hostId?: string;
      hours?: string;
      since?: string;
      until?: string;
      limit?: string;
    };
  }>('/api/changes', async (request) => {
    const q = request.query;
    if (!deps.changes) return { changes: [], trackingSince: {}, demo: true } satisfies ChangesView;
    const now = Date.now();
    const until = Number(q.until) > 0 ? Number(q.until) : now;
    const hours = Math.min(Math.max(Number(q.hours) || 24, 1), 24 * 90);
    const since = Number(q.since) > 0 ? Number(q.since) : until - hours * HOUR;
    const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
    return deps.changes(since, until, q.hostId || null, limit);
  });
}
