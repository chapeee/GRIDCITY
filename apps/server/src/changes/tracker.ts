import type { ChangeEvent, ChangeKind, HostState } from '@app/shared';
import type { ContainerSnapshot } from '../insights/containers';
import type { AppDatabase } from '../storage/database';
import type { AuditEntry } from '../storage/audit-log';
import {
  bootTime,
  containerBaseline,
  diffBoot,
  diffContainers,
  diffPackages,
  diffPorts,
  portBaseline,
  type ChangeDraft,
  type ContainerBaseline,
} from './diff';

/** Changes are kept this long. */
const KEEP_MS = 90 * 24 * 3_600_000;

interface Row {
  id: number;
  at: number;
  hostId: string;
  kind: ChangeKind;
  subject: string;
  from: string | null;
  to: string | null;
  detail: string;
}

/** The change_events table. */
export class ChangeStore {
  private readonly insert;
  private readonly prune;

  constructor(private readonly db: AppDatabase) {
    this.insert = db.prepare(
      `INSERT INTO change_events (at, host_id, kind, subject, from_value, to_value, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    this.prune = db.prepare('DELETE FROM change_events WHERE at < ?');
  }

  append(hostId: string, drafts: readonly ChangeDraft[], now: number): void {
    if (drafts.length === 0) return;
    this.db.transaction(() => {
      for (const d of drafts) {
        this.insert.run(d.at, hostId, d.kind, d.subject, d.from, d.to, d.detail);
      }
      this.prune.run(now - KEEP_MS);
    })();
  }

  /** Newest first. */
  between(since: number, until: number, hostId: string | null, limit = 500): ChangeEvent[] {
    const rows = this.db
      .prepare(
        `SELECT id, at, host_id AS hostId, kind, subject, from_value AS "from", to_value AS "to", detail
         FROM change_events WHERE at >= ? AND at <= ? ${hostId ? 'AND host_id = ?' : ''}
         ORDER BY at DESC, id DESC LIMIT ?`,
      )
      .all(...(hostId ? [since, until, hostId, limit] : [since, until, limit])) as Row[];
    return rows.map((r) => ({ ...r, source: 'observed' as const }));
  }
}

/** Baselines and "tracking since", kept across restarts (the ThreatStore's JSON keys). */
export interface BaselineStore {
  getJson<T>(key: string): T | null;
  setJson(key: string, value: unknown, now: number): void;
}

export interface ChangeTrackerDeps {
  hostIds(): readonly string[];
  /** The latest container check of a server. */
  containers(hostId: string): (ContainerSnapshot & { at: number }) | null;
  states(): readonly HostState[];
  baselines: BaselineStore;
  store: ChangeStore;
  now?(): number;
  /** Checks for new readings this often (default 60 s): diffing is cheap, the readings come from other polls. */
  intervalMs?: number;
}

/**
 * Compares what other polls read (containers, listening ports, uptime,
 * installed packages) with the previous reading of the same server and stores
 * the differences. The first reading of a server only sets the baseline:
 * nothing before it is known, so nothing is invented.
 */
export class ChangeTracker {
  private timer: NodeJS.Timeout | null = null;
  private readonly seenContainers = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly deps: ChangeTrackerDeps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.timer ??= setInterval(() => this.check(), this.deps.intervalMs ?? 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Reads every server's latest readings once. */
  check(): void {
    const now = this.now();
    for (const hostId of this.deps.hostIds()) {
      const snapshot = this.deps.containers(hostId);
      if (snapshot && snapshot.at !== this.seenContainers.get(hostId)) {
        this.seenContainers.set(hostId, snapshot.at);
        this.observeContainers(hostId, snapshot, now);
      }
    }
    const ids = new Set(this.deps.hostIds());
    for (const state of this.deps.states()) {
      if (ids.has(state.hostId)) this.observeHost(state, now);
    }
  }

  observeContainers(hostId: string, snapshot: ContainerSnapshot, now: number): void {
    // Docker unreachable says nothing about the containers; it is not "all removed".
    if (snapshot.docker !== 'ok') return;
    const next = containerBaseline(snapshot.containers);
    this.compare<ContainerBaseline>(`containers:${hostId}`, hostId, next, now, (before) =>
      diffContainers(before, next, now),
    );
  }

  observeHost(state: HostState, now: number): void {
    if (state.stale || state.status === 'offline' || state.status === 'unknown') return;
    const boot = bootTime(state.lastSeenAt, state.uptimeSeconds);
    if (boot !== null) {
      const key = `changes:boot:${state.hostId}`;
      const before = this.deps.baselines.getJson<number>(key);
      const drafts = diffBoot(before, boot);
      this.deps.store.append(state.hostId, drafts, now);
      // Keep the earliest estimate unless it rebooted, so slow drift never adds up to a "reboot".
      if (before === null || drafts.length > 0 || boot < before) {
        this.deps.baselines.setJson(key, boot, now);
      }
      this.markTracking(state.hostId, now);
    }
    const listening = state.services?.listening ?? [];
    // An empty list means the ports could not be read (sshd always listens), not that all closed.
    if (listening.length > 0) {
      const next = portBaseline(listening);
      this.compare(`ports:${state.hostId}`, state.hostId, next, now, (before) =>
        diffPorts(before, next, now),
      );
    }
  }

  observePackages(
    hostId: string,
    packages: readonly { name: string; version: string }[],
    now: number,
  ): void {
    if (packages.length === 0) return;
    const next = Object.fromEntries(packages.map((p) => [p.name, p.version]));
    this.compare(`packages:${hostId}`, hostId, next, now, (before) =>
      diffPackages(before, next, now),
    );
  }

  /** When change tracking started per server. */
  trackingSince(): Record<string, number> {
    return Object.fromEntries(
      this.deps
        .hostIds()
        .map((id) => [id, this.deps.baselines.getJson<number>(`changes:since:${id}`)] as const)
        .filter((entry): entry is readonly [string, number] => entry[1] !== null),
    );
  }

  private compare<T>(
    facet: string,
    hostId: string,
    next: T,
    now: number,
    diff: (before: T) => ChangeDraft[],
  ): void {
    const key = `changes:${facet}`;
    const before = this.deps.baselines.getJson<T>(key);
    if (before !== null) this.deps.store.append(hostId, diff(before), now);
    this.deps.baselines.setJson(key, next, now);
    this.markTracking(hostId, now);
  }

  private markTracking(hostId: string, now: number): void {
    const key = `changes:since:${hostId}`;
    if (this.deps.baselines.getJson<number>(key) === null)
      this.deps.baselines.setJson(key, now, now);
  }
}

/** What people and AI agents changed through GRIDCITY, from the audit log. */
const AUDITED_CHANGES = new Set([
  'container_action',
  'agent_command_run',
  'fleet_command_run',
  'runbook_run',
  'threat_fixed',
  'host_edited',
  'resource_changed',
  'engine_changed',
]);

export function auditedChanges(entries: readonly AuditEntry[]): ChangeEvent[] {
  return entries
    .filter((e) => e.hostId !== null && AUDITED_CHANGES.has(e.kind))
    .map((e) => ({
      id: 0,
      at: e.at,
      hostId: e.hostId!,
      kind: 'action' as const,
      subject: e.kind.replace(/_/g, ' '),
      from: null,
      to: null,
      detail: e.detail ?? e.kind.replace(/_/g, ' '),
      source: 'gridcity' as const,
    }));
}

/** Observed and audited changes together, newest first. */
export function mergeChanges(
  observed: readonly ChangeEvent[],
  audited: readonly ChangeEvent[],
  limit: number,
): ChangeEvent[] {
  return [...observed, ...audited].sort((a, b) => b.at - a.at).slice(0, limit);
}
