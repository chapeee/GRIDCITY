import {
  ENGINE_CATALOG,
  hasCapability,
  type EngineCapability,
  type EngineRecord,
  type Host,
  type ServerEngines,
} from '@app/shared';
import type { AuditLog } from '../storage/audit-log';
import { ENGINE_PROBE_SCRIPT, parseProbe } from './probe';

/** The SSH connection of a server (HostConnection). */
export interface ProbeRunner {
  exec(command: string, stdin: string, timeoutMs: number): Promise<{ stdout: string }>;
}

/** Where the last probe of each server is kept across restarts (the ThreatStore's JSON keys). */
export interface EngineStateStore {
  getJson<T>(key: string): T | null;
  setJson(key: string, value: unknown, now: number): void;
}

export interface EngineRegistryOptions {
  hosts(): readonly Host[];
  runnerFor(hostId: string): ProbeRunner | undefined;
  store?: EngineStateStore;
  audit?: Pick<AuditLog, 'append'>;
  onChange?(servers: ServerEngines[]): void;
  now?: () => number;
  /** How often every server is probed (default 10 minutes). */
  intervalMs?: number;
  /** Failed probes in a row before the circuit opens (default 3). */
  failureThreshold?: number;
  /** How long an open circuit pauses probes of that server (default 15 minutes). */
  pauseMs?: number;
  log?(message: string): void;
}

const PROBE_TIMEOUT_MS = 30_000;

interface Saved {
  server: ServerEngines;
  viaSudo: string[];
}

/**
 * The engine registry: knows, per server, which engines GRIDCITY can use and
 * with which capabilities, when each was last seen working, and whether the
 * probe itself is healthy. A server whose probe keeps failing is paused for a
 * while (circuit breaker) instead of being hammered; everything else carries
 * on. Status changes are written to the audit log, so "Docker became
 * unreachable" shows up on the incident timeline.
 */
export class EngineRegistry {
  private readonly servers = new Map<string, Saved>();
  private readonly failures = new Map<string, number>();
  private readonly probing = new Set<string>();
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private first: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: EngineRegistryOptions) {
    this.now = options.now ?? Date.now;
  }

  start(): void {
    this.timer = setInterval(() => void this.probeAll(), this.options.intervalMs ?? 10 * 60_000);
    this.first = setTimeout(() => void this.probeAll(), 6_000);
    this.timer.unref?.();
    this.first.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.first) clearTimeout(this.first);
    this.timer = this.first = null;
  }

  /** Every server, probed or not (a server never probed shows checkedAt null). */
  view(): ServerEngines[] {
    return this.options.hosts().map((host) => this.server(host.id) ?? this.empty(host));
  }

  server(hostId: string): ServerEngines | undefined {
    const host = this.options.hosts().find((h) => h.id === hostId);
    if (!host) return undefined;
    const saved = this.load(hostId);
    return saved ? { ...saved.server, hostName: host.name } : undefined;
  }

  has(hostId: string, capability: EngineCapability): boolean {
    return hasCapability(this.server(hostId), capability);
  }

  /** Engines this user reaches only through `sudo -n` on that server. */
  viaSudo(hostId: string, engineId: string): boolean {
    return this.load(hostId)?.viaSudo.includes(engineId) ?? false;
  }

  /** Probes every connected server (a manual "check now" ignores open circuits). */
  async probeAll(force = false): Promise<void> {
    await Promise.all(this.options.hosts().map((host) => this.probe(host, force)));
  }

  async probe(host: Host, force = false): Promise<ServerEngines | undefined> {
    const runner = this.options.runnerFor(host.id);
    if (!runner || this.probing.has(host.id)) return this.server(host.id);
    const previous = this.load(host.id);
    const paused = previous?.server.pausedUntil ?? null;
    if (!force && paused !== null && paused > this.now()) return this.server(host.id);
    this.probing.add(host.id);
    try {
      const { stdout } = await runner.exec('sh -s', ENGINE_PROBE_SCRIPT, PROBE_TIMEOUT_MS);
      const parsed = parseProbe(stdout);
      if (!parsed) throw new Error('the probe did not finish');
      this.failures.delete(host.id);
      const now = this.now();
      const before = new Map(previous?.server.engines.map((e) => [e.engineId, e]) ?? []);
      const engines: EngineRecord[] = ENGINE_CATALOG.map((manifest) => {
        const found = parsed.engines.find((e) => e.engineId === manifest.id) ?? {
          engineId: manifest.id,
          status: 'missing' as const,
          version: null,
          capabilities: [],
          note: null,
        };
        // "Worked" means it could do something: degraded with no capability is not working.
        const working =
          found.status === 'active' ||
          (found.status === 'degraded' && found.capabilities.length > 0);
        return {
          ...found,
          lastSuccessAt: working ? now : (before.get(manifest.id)?.lastSuccessAt ?? null),
        };
      });
      if (previous?.server.checkedAt) this.auditChanges(host, before, engines);
      const server: ServerEngines = {
        hostId: host.id,
        hostName: host.name,
        checkedAt: now,
        probeError: null,
        pausedUntil: null,
        engines,
      };
      this.save(host.id, { server, viaSudo: parsed.viaSudo });
      this.changed();
      return server;
    } catch (error) {
      const count = (this.failures.get(host.id) ?? 0) + 1;
      this.failures.set(host.id, count);
      const threshold = this.options.failureThreshold ?? 3;
      const pausedUntil =
        count >= threshold ? this.now() + (this.options.pauseMs ?? 15 * 60_000) : null;
      const message = (error as Error).message;
      this.options.log?.(`engine probe on ${host.name} failed (${count}x): ${message}`);
      const base = previous?.server ?? this.empty(host);
      // Keep the last known engines (marked by their lastSuccessAt), but say the probe failed.
      this.save(host.id, {
        server: { ...base, probeError: message.slice(0, 300), pausedUntil },
        viaSudo: previous?.viaSudo ?? [],
      });
      this.changed();
      return this.server(host.id);
    } finally {
      this.probing.delete(host.id);
    }
  }

  private auditChanges(host: Host, before: Map<string, EngineRecord>, after: EngineRecord[]): void {
    for (const engine of after) {
      const old = before.get(engine.engineId);
      if (!old || old.status === engine.status) continue;
      const name = ENGINE_CATALOG.find((m) => m.id === engine.engineId)?.name ?? engine.engineId;
      this.options.audit?.append(
        'engine_changed',
        host.id,
        `${name}: ${old.status} → ${engine.status}${engine.version ? ` (${engine.version})` : ''}${engine.note ? `: ${engine.note}` : ''}`,
      );
    }
  }

  private empty(host: Host): ServerEngines {
    return {
      hostId: host.id,
      hostName: host.name,
      checkedAt: null,
      probeError: null,
      pausedUntil: null,
      engines: [],
    };
  }

  private load(hostId: string): Saved | undefined {
    const cached = this.servers.get(hostId);
    if (cached) return cached;
    const stored = this.options.store?.getJson<Saved>(`engines:${hostId}`) ?? undefined;
    if (stored) this.servers.set(hostId, stored);
    return stored;
  }

  private save(hostId: string, saved: Saved): void {
    this.servers.set(hostId, saved);
    this.options.store?.setJson(`engines:${hostId}`, saved, this.now());
  }

  private changed(): void {
    this.options.onChange?.(this.view());
  }
}
