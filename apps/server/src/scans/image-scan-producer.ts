import type { Host, ImageScan } from '@app/shared';
import type { ThreatDraft } from '../threats/detect';
import type { InsightProducer, ProducerResult } from '../threats/threat-hub';
import type { ContainerSnapshot } from '../insights/containers';
import { isImageRef, parseTrivyReport, trivyCommand } from './trivy';

const HOUR = 3_600_000;

export interface ScanRunner {
  exec(command: string, stdin: string, timeoutMs: number): Promise<{ stdout: string }>;
}

/** Scans and settings, kept across restarts (the ThreatStore's JSON keys). */
export interface ScanStore {
  getJson<T>(key: string): T | null;
  setJson(key: string, value: unknown, now: number): void;
}

export interface ImageScanDeps {
  hosts(): readonly Host[];
  runnerFor(hostId: string): ScanRunner | undefined;
  /** The latest container check of a server. */
  snapshot(hostId: string): ContainerSnapshot | null;
  /** The registry says Trivy can scan images on this server. */
  canScan(hostId: string): boolean;
  /** Trivy has to run through `sudo -n` there. */
  viaSudo(hostId: string): boolean;
  /** Where the images live on that server. */
  imageSource(hostId: string): 'docker' | 'podman';
  /** Trivy's version there, for the record. */
  trivyVersion(hostId: string): string | null;
  store: ScanStore;
  /** Off by default (Settings → Engines): nothing new is scanned, findings stay as they were. */
  enabled(): boolean;
  /** Images scanned per server per round (default 2): one at a time, never all at once. */
  perRound?: number;
  /** A scan is redone after this long, for newly published CVEs (default 24 h). */
  maxAgeMs?: number;
  /** A failed scan is retried after this long (default 6 h). */
  retryMs?: number;
  log?(message: string): void;
}

interface ImageInUse {
  imageId: string;
  image: string;
  containers: string[];
}

/** Images used by containers that run (or try to), one entry per image id. */
export function imagesInUse(snapshot: ContainerSnapshot): ImageInUse[] {
  const byId = new Map<string, ImageInUse>();
  for (const c of snapshot.containers) {
    if (!c.imageId || !['running', 'restarting', 'paused'].includes(c.state)) continue;
    const entry = byId.get(c.imageId) ?? { imageId: c.imageId, image: c.image, containers: [] };
    entry.containers.push(c.name);
    byId.set(c.imageId, entry);
  }
  return [...byId.values()];
}

const key = (hostId: string, imageId: string) => `imagescan:${hostId}:${imageId}`;
const shortId = (imageId: string) => imageId.replace(/^sha256:/, '').slice(0, 12);

/**
 * Scans the images of running containers with Trivy, where the engine
 * registry found it, and turns serious vulnerabilities into findings on the
 * server (red ring, Security panel, alerts). Only images that changed (or
 * whose scan is older than a day) are scanned, a couple per round, one at a
 * time, at the lowest CPU priority.
 */
export function createImageScanProducer(deps: ImageScanDeps): InsightProducer & {
  scan(hostId: string, imageId: string): ImageScan | null;
} {
  const perRound = deps.perRound ?? 2;
  const maxAge = deps.maxAgeMs ?? 24 * HOUR;
  const retry = deps.retryMs ?? 6 * HOUR;
  return {
    name: 'images',
    intervalMs: 15 * 60_000,
    scan: (hostId, imageId) => deps.store.getJson<ImageScan>(key(hostId, imageId)),
    async run(now) {
      const results: ProducerResult[] = [];
      for (const host of deps.hosts()) {
        const snapshot = deps.snapshot(host.id);
        if (!snapshot || snapshot.docker !== 'ok') continue;
        if (!deps.canScan(host.id)) {
          results.push({
            targetId: host.id,
            targetName: host.name,
            drafts: [],
            checkedScopes: [],
            coverage: [
              {
                name: 'Image scan (Trivy)',
                ok: false,
                note: 'Trivy is not installed (or cannot read the images): see Engines',
              },
            ],
          });
          continue;
        }
        const images = imagesInUse(snapshot);
        const runner = deps.runnerFor(host.id);
        let scanned = 0;
        let failures = 0;
        if (deps.enabled() && runner) {
          for (const image of images) {
            if (scanned >= perRound || failures >= 2) break;
            const previous = deps.store.getJson<ImageScan>(key(host.id, image.imageId));
            const due = !previous || now - previous.scannedAt > (previous.error ? retry : maxAge);
            if (!due) continue;
            const ref = isImageRef(image.image) ? image.image : image.imageId;
            if (!isImageRef(ref)) continue;
            scanned++;
            let output: string;
            try {
              output = (
                await runner.exec(
                  trivyCommand(ref, deps.imageSource(host.id), deps.viaSudo(host.id)),
                  '',
                  11 * 60_000,
                )
              ).stdout;
            } catch (error) {
              output = `ERROR ${(error as Error).message}`;
            }
            const result = parseTrivyReport(output, {
              hostId: host.id,
              imageId: image.imageId,
              image: image.image,
              scannedAt: now,
              engineVersion: deps.trivyVersion(host.id),
            });
            if (result.error) {
              failures++;
              deps.log?.(`Trivy scan of ${image.image} on ${host.name} failed: ${result.error}`);
            }
            deps.store.setJson(key(host.id, image.imageId), result, now);
          }
        }
        const drafts: ThreatDraft[] = [];
        let waiting = 0;
        let failed = 0;
        for (const image of images) {
          const scan = deps.store.getJson<ImageScan>(key(host.id, image.imageId));
          if (!scan) {
            waiting++;
            continue;
          }
          if (scan.error) {
            failed++;
            continue;
          }
          const draft = findingFor(scan, image, now);
          if (draft) drafts.push(draft);
        }
        const parts = [
          `${images.length - waiting - failed} of ${images.length} images scanned`,
          waiting ? `${waiting} waiting (a few per round)` : '',
          failed ? `${failed} failed (retried later)` : '',
          deps.enabled() ? '' : 'scanning is off',
        ].filter(Boolean);
        results.push({
          targetId: host.id,
          targetName: host.name,
          drafts,
          // Images no longer in use resolve their findings; ones not scanned yet have none.
          checkedScopes: ['images'],
          coverage: [{ name: 'Image scan (Trivy)', ok: failed === 0, note: parts.join(', ') }],
        });
      }
      return results;
    },
  };
}

function findingFor(scan: ImageScan, image: ImageInUse, now: number): ThreatDraft | null {
  const { CRITICAL: critical, HIGH: high } = scan.counts;
  if (critical === 0 && high === 0) return null;
  const serious = scan.vulnerabilities.filter(
    (v) => v.severity === 'CRITICAL' || v.severity === 'HIGH',
  );
  const fixableSerious = serious.filter((v) => v.fixed).length;
  const worst = serious
    .slice(0, 5)
    .map((v) => `${v.id} in ${v.pkg} ${v.installed}${v.fixed ? ` (fixed in ${v.fixed})` : ''}`)
    .join('; ');
  const what = [critical ? `${critical} critical` : '', high ? `${high} high` : '']
    .filter(Boolean)
    .join(' and ');
  return {
    key: `image:${shortId(scan.imageId)}`,
    scope: 'images',
    source: 'trivy',
    severity: critical > 0 ? 'high' : 'medium',
    category: 'vulnerable-package',
    title: `Image ${scan.image} has ${what} vulnerabilities`,
    detail:
      `Used by ${image.containers.join(', ')}. Trivy ${scan.engineVersion ?? ''} found ${what} ` +
      `(${fixableSerious} with a fix published) in ${scan.os ?? 'the image'}. Worst: ${worst}.`,
    advice:
      fixableSerious > 0
        ? `Pull a newer ${scan.image.split(':')[0]} tag and recreate the container (docker compose pull && docker compose up -d), or rebuild your image on an updated base. The container's Vulnerabilities tab lists every package and its fixed version.`
        : 'No fixed versions are published yet for the serious ones: watch for a new image, or check whether the vulnerable packages are reachable in your use.',
    attackerIp: null,
    count: critical + high,
    firstSeen: now,
    lastSeen: now,
    blocked: null,
  };
}
