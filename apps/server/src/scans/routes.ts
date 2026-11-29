import { isContainerRef, type ImageScan } from '@app/shared';
import type { FastifyInstance } from 'fastify';
import type { AuditLog } from '../storage/audit-log';
import type { ContainerSnapshot } from '../insights/containers';

export interface ScanRouteDeps {
  /** Null with demo data. */
  scans: {
    scan(hostId: string, imageId: string): ImageScan | null;
    enabled(): boolean;
    setEnabled(enabled: boolean): void;
    /** Starts a scan round now; does not wait for it. */
    runNow(): void;
  } | null;
  containers(hostId: string): ContainerSnapshot | null;
  audit: Pick<AuditLog, 'append'>;
}

const DEMO = 'Demo data: there are no real images to scan.';

/** Image vulnerability scans: per container, and the scanning switch. */
export function registerScanRoutes(app: FastifyInstance, deps: ScanRouteDeps): void {
  app.get<{ Params: { hostId: string; name: string } }>(
    '/api/containers/:hostId/:name/vulnerabilities',
    async (request, reply) => {
      const scans = deps.scans;
      if (!scans) return reply.code(409).send({ error: DEMO });
      const { hostId, name } = request.params;
      if (!isContainerRef(name)) return reply.code(400).send({ error: 'not a container name' });
      const container = deps.containers(hostId)?.containers.find((c) => c.name === name);
      if (!container) {
        return reply
          .code(404)
          .send({ error: `GRIDCITY has not seen a container "${name}" on that server yet.` });
      }
      return {
        image: container.image,
        imageId: container.imageId,
        enabled: scans.enabled(),
        scan: container.imageId ? scans.scan(hostId, container.imageId) : null,
      };
    },
  );

  app.get('/api/images/settings', async (_request, reply) => {
    if (!deps.scans) return reply.code(409).send({ error: DEMO });
    return { enabled: deps.scans.enabled() };
  });

  app.put<{ Body: { enabled?: unknown } }>('/api/images/settings', async (request, reply) => {
    const scans = deps.scans;
    if (!scans) return reply.code(409).send({ error: DEMO });
    const enabled = request.body?.enabled;
    if (typeof enabled !== 'boolean')
      return reply.code(422).send({ error: 'enabled must be true or false' });
    if (enabled !== scans.enabled()) {
      scans.setEnabled(enabled);
      deps.audit.append(
        'settings_changed',
        null,
        `image vulnerability scanning ${enabled ? 'switched on' : 'switched off'}`,
      );
      if (enabled) scans.runNow();
    }
    return { enabled: scans.enabled() };
  });

  /** A scan round now (a couple of images per server); results arrive with the next refresh. */
  app.post('/api/images/scan', async (_request, reply) => {
    const scans = deps.scans;
    if (!scans) return reply.code(409).send({ error: DEMO });
    if (!scans.enabled()) return reply.code(409).send({ error: 'Image scanning is switched off.' });
    scans.runNow();
    return reply.code(202).send({ started: true });
  });
}
