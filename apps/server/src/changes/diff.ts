import type { ChangeEvent, ListeningPort } from '@app/shared';
import type { ContainerInfo } from '../insights/containers';

/** A change before it is stored: no id, no host yet. */
export type ChangeDraft = Omit<ChangeEvent, 'id' | 'hostId' | 'source'>;

const short = (imageId: string | null) => (imageId ?? '').replace(/^sha256:/, '').slice(0, 12);
const imageLabel = (c: { image: string; imageId: string | null }) =>
  c.imageId ? `${c.image} (${short(c.imageId)})` : c.image;

export interface ContainerBaseline {
  [name: string]: { image: string; imageId: string | null };
}

export function containerBaseline(containers: readonly ContainerInfo[]): ContainerBaseline {
  return Object.fromEntries(
    containers.map((c) => [c.name, { image: c.image, imageId: c.imageId }]),
  );
}

/**
 * Containers that appeared, disappeared or now run another image (a deploy:
 * same name, new image id, which is what `docker compose up` after a pull does).
 */
export function diffContainers(
  before: ContainerBaseline,
  after: ContainerBaseline,
  now: number,
): ChangeDraft[] {
  const changes: ChangeDraft[] = [];
  for (const [name, next] of Object.entries(after)) {
    const previous = before[name];
    if (!previous) {
      changes.push({
        at: now,
        kind: 'container-added',
        subject: name,
        from: null,
        to: imageLabel(next),
        detail: `New container ${name} running ${imageLabel(next)}`,
      });
    } else if (previous.imageId && next.imageId && previous.imageId !== next.imageId) {
      changes.push({
        at: now,
        kind: 'container-deployed',
        subject: name,
        from: imageLabel(previous),
        to: imageLabel(next),
        detail: `${name} now runs ${imageLabel(next)} (was ${imageLabel(previous)})`,
      });
    }
  }
  for (const [name, previous] of Object.entries(before)) {
    if (after[name]) continue;
    changes.push({
      at: now,
      kind: 'container-removed',
      subject: name,
      from: imageLabel(previous),
      to: null,
      detail: `Container ${name} (${imageLabel(previous)}) was removed`,
    });
  }
  return changes;
}

const LOOPBACK = /^(127\.|::1$|\[::1\]$|localhost$)/;

/** Ports reachable from outside the server ("tcp/8080" → "0.0.0.0 nginx"). Loopback ones are left out. */
export function portBaseline(listening: readonly ListeningPort[]): Record<string, string> {
  const ports: Record<string, string> = {};
  for (const p of listening) {
    if (LOOPBACK.test(p.address)) continue;
    const key = `${p.protocol}/${p.port}`;
    ports[key] ??= `${p.address}${p.process ? ` ${p.process}` : ''}`;
  }
  return ports;
}

export function diffPorts(
  before: Record<string, string>,
  after: Record<string, string>,
  now: number,
): ChangeDraft[] {
  const changes: ChangeDraft[] = [];
  for (const [key, what] of Object.entries(after)) {
    if (key in before) continue;
    changes.push({
      at: now,
      kind: 'port-opened',
      subject: key,
      from: null,
      to: what,
      detail: `Now listening on ${key} (${what})`,
    });
  }
  for (const [key, what] of Object.entries(before)) {
    if (key in after) continue;
    changes.push({
      at: now,
      kind: 'port-closed',
      subject: key,
      from: what,
      to: null,
      detail: `No longer listening on ${key} (was ${what})`,
    });
  }
  return changes;
}

/** Boot time (ms) from the uptime a poll read; null without one. */
export function bootTime(lastSeenAt: number | null, uptimeSeconds: number | null): number | null {
  if (lastSeenAt === null || uptimeSeconds === null) return null;
  return lastSeenAt - uptimeSeconds * 1000;
}

/** Clock drift and poll timing move the computed boot time a little; a reboot moves it a lot. */
const REBOOT_MARGIN_MS = 2 * 60_000;

export function diffBoot(before: number | null, after: number | null): ChangeDraft[] {
  if (before === null || after === null || after - before < REBOOT_MARGIN_MS) return [];
  return [
    {
      at: after,
      kind: 'reboot',
      subject: 'server',
      from: new Date(before).toISOString(),
      to: new Date(after).toISOString(),
      detail: `The server restarted (booted at ${new Date(after).toISOString()})`,
    },
  ];
}

/** More package changes than this in one check (an upgrade run) are kept as one summary per kind. */
export const PACKAGE_SUMMARY_OVER = 20;

export function diffPackages(
  before: Record<string, string>,
  after: Record<string, string>,
  now: number,
): ChangeDraft[] {
  const installed: ChangeDraft[] = [];
  const removed: ChangeDraft[] = [];
  const changed: ChangeDraft[] = [];
  for (const [name, version] of Object.entries(after)) {
    const previous = before[name];
    if (previous === undefined) {
      installed.push({
        at: now,
        kind: 'package-installed',
        subject: name,
        from: null,
        to: version,
        detail: `Installed ${name} ${version}`,
      });
    } else if (previous !== version) {
      changed.push({
        at: now,
        kind: 'package-upgraded',
        subject: name,
        from: previous,
        to: version,
        detail: `${name} ${previous} → ${version}`,
      });
    }
  }
  for (const [name, version] of Object.entries(before)) {
    if (name in after) continue;
    removed.push({
      at: now,
      kind: 'package-removed',
      subject: name,
      from: version,
      to: null,
      detail: `Removed ${name} ${version}`,
    });
  }
  return [installed, removed, changed].flatMap((group) => summarise(group));
}

function summarise(group: ChangeDraft[]): ChangeDraft[] {
  if (group.length <= PACKAGE_SUMMARY_OVER) return group;
  const first = group[0]!;
  const verb =
    first.kind === 'package-installed'
      ? 'installed'
      : first.kind === 'package-removed'
        ? 'removed'
        : 'changed';
  const names = group
    .slice(0, 12)
    .map((c) => (c.kind === 'package-upgraded' ? c.detail : c.subject));
  return [
    {
      at: first.at,
      kind: first.kind,
      subject: `${group.length} packages`,
      from: null,
      to: null,
      detail: `${group.length} packages ${verb}: ${names.join(', ')}, …`,
    },
  ];
}
