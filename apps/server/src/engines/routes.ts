import { ENGINE_CATALOG, type EnginesView, type Host } from '@app/shared';
import type { FastifyInstance } from 'fastify';
import type { EngineRegistry } from './registry';

export interface EngineRouteDeps {
  /** Null with demo data. */
  registry: EngineRegistry | null;
  hosts(): readonly Host[];
}

/** The engine registry: what each server can do, and the manifests behind it. */
export function registerEngineRoutes(app: FastifyInstance, deps: EngineRouteDeps): void {
  const view = (): EnginesView => ({
    servers: deps.registry?.view() ?? [],
    catalog: [...ENGINE_CATALOG],
    demo: deps.registry === null,
  });

  app.get('/api/engines', async () => view());

  /** Probes now, ignoring paused (failing) servers: the user asked. */
  app.post<{ Body: { hostId?: unknown } }>('/api/engines/check', async (request, reply) => {
    const registry = deps.registry;
    if (!registry) return reply.code(409).send({ error: 'Demo data: there are no real servers.' });
    const hostId = typeof request.body?.hostId === 'string' ? request.body.hostId : null;
    if (hostId) {
      const host = deps.hosts().find((h) => h.id === hostId);
      if (!host) return reply.code(404).send({ error: `There is no server "${hostId}".` });
      await registry.probe(host, true);
    } else {
      await registry.probeAll(true);
    }
    return view();
  });
}
