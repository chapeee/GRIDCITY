import { CONTAINER_ACTIONS, type ContainerAction } from '@app/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { ContainerError, LOG_SINCE, type LogSince } from './adapter';
import type { ContainerService } from './service';

export interface ContainerRouteDeps {
  /** Null with demo data: there are no real containers. */
  service: ContainerService | null;
}

type Params = { hostId: string; name: string };

const DEMO = 'Demo data: there are no real containers.';

async function handle<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof ContainerError)
      return reply.code(error.status).send({ error: error.message });
    return reply.code(502).send({ error: (error as Error).message });
  }
}

/**
 * Container details, logs and actions. Reads are plain GETs; actions are
 * POSTs, so they need the session token and the Origin check like every
 * other write.
 */
export function registerContainerRoutes(app: FastifyInstance, deps: ContainerRouteDeps): void {
  app.get<{ Params: Params }>('/api/containers/:hostId/:name/inspect', async (request, reply) => {
    const service = deps.service;
    if (!service) return reply.code(409).send({ error: DEMO });
    return handle(reply, async () => ({
      details: await service.inspect(request.params.hostId, request.params.name),
    }));
  });

  app.get<{ Params: Params; Querystring: { tail?: string; since?: string } }>(
    '/api/containers/:hostId/:name/logs',
    async (request, reply) => {
      const service = deps.service;
      if (!service) return reply.code(409).send({ error: DEMO });
      const since = LOG_SINCE.includes(request.query.since as LogSince)
        ? (request.query.since as LogSince)
        : undefined;
      return handle(reply, async () => ({
        logs: await service.logs(request.params.hostId, request.params.name, {
          tail: Number(request.query.tail ?? 200),
          since,
        }),
      }));
    },
  );

  app.post<{ Params: Params; Body: { action?: unknown } }>(
    '/api/containers/:hostId/:name/action',
    async (request, reply) => {
      const service = deps.service;
      if (!service) return reply.code(409).send({ error: DEMO });
      const action = request.body?.action;
      if (typeof action !== 'string' || !CONTAINER_ACTIONS.includes(action as ContainerAction)) {
        return reply
          .code(422)
          .send({ error: `action must be one of: ${CONTAINER_ACTIONS.join(', ')}` });
      }
      return handle(reply, async () => ({
        result: await service.perform(
          request.params.hostId,
          request.params.name,
          action as ContainerAction,
          'you',
        ),
      }));
    },
  );
}
