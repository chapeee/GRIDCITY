import {
  blastRadius,
  rootCauses,
  type District,
  type DoctorReport,
  type Link,
  type Runbook,
  type ThreatsView,
} from '@app/shared';
import type {
  AgentActivity,
  ApprovalInput,
  Host,
  HostState,
  Resource,
  ResourceMetric,
  ResourceState,
} from '@app/shared';
import {
  actionsFor,
  CONTAINER_ACTIONS,
  DISRUPTIVE_CONTAINER_ACTIONS,
  isContainerRef,
  type ContainerAction,
  type ChangesView,
  type ContainerActionResult,
  type ImageScan,
  type ServerEngines,
} from '@app/shared';
import { randomUUID } from 'node:crypto';
import type { ContainerSnapshot } from '../insights/containers';
import type { ExecResult } from '../ssh/host-connection';
import type { AuditLog } from '../storage/audit-log';
import type { ApprovalGate, ApprovalOutcome } from './approvals';
import { commandRisk } from './command-risk';

/** What the tools need from the running fleet. */
export interface FleetAccess {
  hosts(): readonly Host[];
  states(): HostState[];
  isConnected(hostId: string): boolean;
  /** `stdin` is written to the command and then closed, so nothing waits on a prompt. */
  exec(hostId: string, command: string, timeoutMs: number, stdin?: string): Promise<ExecResult>;
  /** Databases, RDS instances and buckets from resources.yaml. */
  resources(): readonly Resource[];
  resourceStates(): ResourceState[];
  /** Demo data has no real servers to run commands on. */
  demoMode(): boolean;
  /** Topology, districts and runbooks (optional: older setups and tests omit them). */
  links?(): readonly Link[];
  districts?(): readonly District[];
  runbooks?(): readonly Runbook[];
  /** Runs the Doctor on a server or resource id (real mode). */
  diagnose?(id: string): Promise<DoctorReport | null>;
  /** Attack and exposure findings (real mode). */
  threats?(): ThreatsView;
  /** The engine registry: engines and capabilities per server (real mode). */
  engines?(): ServerEngines[];
  /** The latest container check of a server (real mode), null before the first one. */
  containers?(hostId: string): (ContainerSnapshot & { at: number }) | null;
  /** The latest vulnerability scan of an image (Trivy), when one was made. */
  imageScan?(hostId: string, imageId: string): ImageScan | null;
  /** Whether image scanning is switched on (Settings → Engines). */
  imageScanning?(): boolean;
  /** Change tracking (real mode): observed and audited changes, newest first. */
  changes?(since: number, until: number, hostId: string | null, limit: number): ChangesView;
  /** Runs a container action and verifies it (real mode). `by` goes to the audit log. */
  containerAction?(
    hostId: string,
    container: string,
    action: ContainerAction,
    by: string,
  ): Promise<ContainerActionResult>;
}

export interface ContainerActionInput {
  server: string;
  container: string;
  action: string;
  reason?: string;
  client: string;
  signal?: AbortSignal;
}

export interface FleetToolsOptions {
  fleet: FleetAccess;
  gate: ApprovalGate;
  audit?: AuditLog;
  /** How long a call waits for the user before answering "waiting" (default 25 s). */
  waitMs?: number;
}

/** A server as an AI sees it: enough to choose one, nothing secret. */
export interface ServerSummary {
  id: string;
  name: string;
  address: string;
  user: string;
  district: string;
  tags: string[];
  connected: boolean;
  status: string;
  statusReason: string | null;
  os: string | null;
  cpuPercent: number | null;
  memoryPercent: number | null;
  disks: string[];
  uptimeHours: number | null;
  /** From service discovery: "22 sshd, 443 nginx"; null until the first discovery. */
  listeningPorts: string[] | null;
  containers: string[] | null;
  failedUnits: string[] | null;
  rebootRequired: boolean | null;
  pendingUpdates: string | null;
}

/** A database, RDS instance or bucket as an AI sees it. Never a secret. */
export interface ResourceSummary {
  id: string;
  name: string;
  kind: string;
  engine: string;
  district: string;
  tags: string[];
  /** Where it lives: "db.internal:5432", a file path, an endpoint. */
  target: string;
  status: string;
  statusReason: string | null;
  stale: boolean;
  lastSeen: string | null;
  /** Label -> value as shown in the app, "unknown" when not known. */
  metrics: Record<string, string>;
  error: string | null;
}

/** Input the AI says the command reads on stdin. */
export interface CommandInputRequest {
  prompt: string;
  secret?: boolean;
}

export interface RunCommandInput {
  /** Server id or name. */
  server: string;
  command: string;
  reason?: string;
  timeoutSeconds?: number;
  /** Something only the user knows that the command reads on stdin. */
  input?: CommandInputRequest;
  /** The AI thinks this is hard to undo: ask the user even on a trusted server. */
  risky?: boolean;
  /** Who asks (shown on the approval card and in the audit log). */
  client: string;
  signal?: AbortSignal;
}

/** Where a command stands, as the AI is told. */
export type RunCommandResult =
  | {
      state: 'done';
      serverId: string;
      exitCode: number | null;
      stdout: string;
      stderr: string;
      /** What the user wrote back when allowing. */
      note: string | null;
    }
  | { state: 'refused'; reason: string }
  | {
      /** Still waiting for the user (or still running): call waitForCommand. */
      state: 'waiting';
      requestId: string;
      serverName: string;
      phase: 'asking' | 'running';
      needsInput: boolean;
    };

type FinalResult = Extract<RunCommandResult, { state: 'done' | 'refused' }>;

interface Job {
  id: string;
  serverName: string;
  needsInput: boolean;
  phase: 'asking' | 'running';
  promise: Promise<FinalResult>;
  result: FinalResult | null;
}

export const MAX_COMMAND_CHARS = 10_000;
const DEFAULT_TIMEOUT_S = 60;
const MAX_TIMEOUT_S = 600;
/** Short enough that no MCP client times out, long enough for a quick click. */
export const DEFAULT_WAIT_MS = 25_000;
/** A finished result nobody collected is dropped after this long. */
const RESULT_KEEP_MS = 15 * 60 * 1000;
/** Output handed back to the AI: the start and the end, which is where errors are. */
const OUTPUT_HEAD_CHARS = 8_000;
const OUTPUT_TAIL_CHARS = 24_000;

/** What sudo prints when the password on stdin is wrong. */
const SUDO_REJECTED = /Sorry, try again|incorrect password attempt|no password was provided/i;

/** `sudo` as a command word (start, after ; & | ( or $( or a space). */
const SUDO_WORD = /(^|[\s;&|(`]|\$\()sudo(?=\s|$)/;
const SUDO_WORDS = /(^|[\s;&|(`]|\$\()sudo(?=\s)(?!\s+(?:-S|--stdin)\b)/g;
const SUDO_NON_INTERACTIVE =
  /(^|[\s;&|(`]|\$\()sudo\s+(?:-[a-zA-Z]*n[a-zA-Z]*|--non-interactive)\b/;

export function usesSudo(command: string): boolean {
  return SUDO_WORD.test(command);
}

/** `sudo` -> `sudo -S -p ''`: read the password from stdin, print no prompt. */
export function withSudoStdin(command: string): string {
  return command.replace(SUDO_WORDS, "$1sudo -S -p ''");
}

/**
 * What the approval card should ask for, if anything. The AI may declare it
 * (a token for `--password-stdin`); a `sudo` by a non-root user gets an
 * optional password field on its own, because the AI cannot type it and
 * must never be handed it.
 */
export function inputFor(
  command: string,
  user: string,
  declared: CommandInputRequest | undefined,
): ApprovalInput | null {
  const prompt = declared?.prompt.trim();
  if (prompt)
    return { prompt: prompt.slice(0, 200), secret: declared?.secret ?? true, optional: false };
  if (user !== 'root' && usesSudo(command) && !SUDO_NON_INTERACTIVE.test(command)) {
    return {
      prompt: `sudo password for ${user} (leave empty if sudo does not ask)`,
      secret: true,
      optional: true,
    };
  }
  return null;
}

/**
 * The fleet, as tools an AI can call. Shared by the MCP endpoint (Claude
 * Code and other MCP clients) and the ACP agent panel, so both follow the
 * same rules: every command waits for the user's approval, runs over the
 * server's existing SSH connection, and lands in the audit log.
 *
 * An AI never hangs on the user: a call waits a short while, then answers
 * "waiting" with a request id so the AI can tell the user to look at the app
 * and pick the result up with {@link waitForCommand}.
 */
export class FleetTools {
  private readonly running = new Map<number, AgentActivity>();
  private nextRun = 0;
  private readonly jobs = new Map<string, Job>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly options: FleetToolsOptions) {}

  listServers(): ServerSummary[] {
    const states = new Map(this.options.fleet.states().map((state) => [state.hostId, state]));
    return this.options.fleet
      .hosts()
      .map((host) => summarize(host, states.get(host.id), this.options.fleet.isConnected(host.id)));
  }

  listResources(): ResourceSummary[] {
    const { fleet } = this.options;
    const states = new Map(fleet.resourceStates().map((state) => [state.resourceId, state]));
    return fleet
      .resources()
      .map((resource) => summarizeResource(resource, states.get(resource.id)));
  }

  /**
   * Everything that is not healthy right now, grouped by likely root cause:
   * a failing building whose own dependencies are healthy explains the
   * failures downstream of it. One call answers "why is everything red?".
   */
  /**
   * Attacks and exposures: open findings worst first with who, what and
   * whether they are blocked, recently ended ones, and which checks could not
   * run (so an empty list is never mistaken for "safe").
   */
  securityFindings() {
    const view = this.options.fleet.threats?.();
    if (!view || view.demo) {
      return {
        note: 'Demo data: security checks run only on real servers and resources.',
        open: [],
        ended: [],
        gaps: [],
      };
    }
    const names = new Map<string, string>([
      ...this.options.fleet.hosts().map((h) => [h.id, h.name] as [string, string]),
      ...this.options.fleet.resources().map((r) => [r.id, r.name] as [string, string]),
    ]);
    const describe = (f: ThreatsView['findings'][number]) => ({
      target: names.get(f.targetId) ?? f.targetId,
      targetId: f.targetId,
      severity: f.severity,
      category: f.category,
      title: f.title,
      detail: f.detail,
      advice: f.advice,
      attackerIp: f.attackerIp,
      events: f.count,
      blocked: f.blocked,
      detectedBy: f.source,
      firstSeen: new Date(f.firstSeen).toISOString(),
      lastSeen: new Date(f.lastSeen).toISOString(),
      ...(f.resolvedAt ? { ended: new Date(f.resolvedAt).toISOString() } : {}),
    });
    return {
      note: 'Detection covers known patterns (failed logins, new accounts and ports, public buckets, open databases, and what CrowdSec/Fail2ban report). It is not proof that nothing else happened.',
      open: view.findings.filter((f) => f.status === 'open').map(describe),
      ended: view.findings
        .filter((f) => f.status === 'resolved')
        .slice(0, 20)
        .map(describe),
      gaps: view.coverage.flatMap((c) =>
        c.checks
          .filter((check) => !check.ok)
          .map((check) => ({
            target: names.get(c.targetId) ?? c.targetId,
            check: check.name,
            why: check.note,
          })),
      ),
    };
  }

  incidentReport() {
    const servers = this.listServers();
    const resources = this.listResources();
    const links = this.options.fleet.links?.() ?? [];
    const all = [
      ...servers.map((s) => ({
        id: s.id,
        name: s.name,
        kind: 'server',
        status: s.status,
        reason: s.statusReason,
        district: s.district,
      })),
      ...resources.map((r) => ({
        id: r.id,
        name: r.name,
        kind: r.engine,
        status: r.stale ? 'stale' : r.status,
        reason: r.statusReason,
        district: r.district,
      })),
    ];
    const troubled = all.filter((entry) => entry.status !== 'online');
    const failing = new Set(
      troubled.filter((t) => t.status === 'offline' || t.status === 'degraded').map((t) => t.id),
    );
    const nameOf = (id: string) => all.find((entry) => entry.id === id)?.name ?? id;
    return {
      healthy: all.length - troubled.length,
      total: all.length,
      rootCauses: rootCauses(links, failing).map((root) => ({
        id: root.id,
        name: nameOf(root.id),
        status: all.find((entry) => entry.id === root.id)?.status,
        reason: all.find((entry) => entry.id === root.id)?.reason ?? null,
        explains: root.explains.map(nameOf),
        atRisk: blastRadius(links, root.id)
          .filter((entry) => !failing.has(entry.id))
          .map((entry) => nameOf(entry.id)),
      })),
      troubled,
    };
  }

  /** Who a building uses, who uses it, and what goes down with it. */
  topology(target?: string) {
    const links = this.options.fleet.links?.() ?? [];
    const districts = this.options.fleet.districts?.() ?? [];
    if (!target) return { districts, links };
    const key = target.trim().toLowerCase();
    const id =
      [...this.listServers(), ...this.listResources()].find(
        (entry) => entry.id.toLowerCase() === key || entry.name.toLowerCase() === key,
      )?.id ?? target;
    return {
      id,
      uses: links
        .filter((l) => l.from === id)
        .map((l) => ({ id: l.to, kind: l.kind, label: l.label })),
      usedBy: links
        .filter((l) => l.to === id)
        .map((l) => ({ id: l.from, kind: l.kind, label: l.label })),
      blastRadius: blastRadius(links, id),
    };
  }

  runbooks() {
    return (this.options.fleet.runbooks?.() ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      command: r.command,
      readOnly: r.readOnly,
      match: r.match,
    }));
  }

  async diagnose(target: string): Promise<DoctorReport | { error: string }> {
    const { fleet } = this.options;
    if (fleet.demoMode())
      return { error: 'The app is showing demo data; there is nothing real to diagnose.' };
    const key = target.trim().toLowerCase();
    const entry = [...this.listServers(), ...this.listResources()].find(
      (item) => item.id.toLowerCase() === key || item.name.toLowerCase() === key,
    );
    if (!entry) return { error: `There is no server or resource "".` };
    const report = await fleet.diagnose?.(entry.id);
    return report ?? { error: 'The Doctor is not available here.' };
  }

  async runCommand(input: RunCommandInput): Promise<RunCommandResult> {
    const { fleet } = this.options;
    if (fleet.demoMode()) {
      return refused('The app is showing demo data; there are no real servers to run commands on.');
    }
    const command = input.command.trim();
    if (!command) return refused('The command is empty.');
    if (command.length > MAX_COMMAND_CHARS) {
      return refused(`The command is longer than ${MAX_COMMAND_CHARS} characters.`);
    }
    const host = findHost(fleet.hosts(), input.server);
    if (!host) {
      const resource = findResource(fleet.resources(), input.server);
      if (resource) {
        return refused(
          `"${resource.name}" is a ${resource.engine} resource, not an SSH server. ` +
            'Commands run only on servers; use list_resources for its status, or run a client ' +
            '(psql, mysql, redis-cli, aws) on a server that can reach it.',
        );
      }
      const known =
        fleet
          .hosts()
          .map((h) => h.id)
          .join(', ') || 'none';
      return refused(`There is no server "${input.server}". Servers: ${known}.`);
    }
    if (!fleet.isConnected(host.id)) {
      return refused(`${host.name} is not connected right now, so nothing can run on it.`);
    }

    const approvalInput = inputFor(command, host.user, input.input);
    const job: Job = {
      id: randomUUID(),
      serverName: host.name,
      needsInput: approvalInput !== null,
      phase: 'asking',
      promise: Promise.resolve(refused('not started')),
      result: null,
    };
    const controller = new AbortController();
    job.promise = this.execute(job, host, command, approvalInput, input, controller.signal);
    this.jobs.set(job.id, job);
    void job.promise.then((result) => {
      job.result = result;
      setTimeout(() => this.jobs.delete(job.id), RESULT_KEEP_MS).unref?.();
    });
    return this.await(job, input.signal, () => controller.abort());
  }

  /**
   * What each server can do: engines found, their versions, the capabilities
   * this SSH user really has, and why the others are missing or denied.
   */
  listEngines(server?: string) {
    const { fleet } = this.options;
    if (!fleet.engines) {
      return { error: 'Engine discovery runs with real servers only (this is demo data).' };
    }
    const wanted = server ? findHost(fleet.hosts(), server) : undefined;
    if (server && !wanted) return { error: `There is no server "${server}".` };
    return {
      servers: fleet
        .engines()
        .filter((s) => !wanted || s.hostId === wanted.id)
        .map((s) => ({
          id: s.hostId,
          name: s.hostName,
          checkedAt: s.checkedAt ? new Date(s.checkedAt).toISOString() : null,
          probeError: s.probeError,
          engines: s.engines
            .filter((e) => e.status !== 'missing')
            .map((e) => ({
              engine: e.engineId,
              status: e.status,
              version: e.version,
              capabilities: e.capabilities,
              note: e.note,
              lastSuccess: e.lastSuccessAt ? new Date(e.lastSuccessAt).toISOString() : null,
            })),
          missing: s.engines.filter((e) => e.status === 'missing').map((e) => e.engineId),
        })),
    };
  }

  /**
   * What changed on the servers in a time window: deploys, containers added or
   * removed, ports opened or closed, packages, reboots (observed) and what was
   * done through GRIDCITY (audited). The first answer to "why did it break?".
   */
  whatChanged(input: { server?: string; hours?: number; until?: string }) {
    const { fleet } = this.options;
    if (!fleet.changes) {
      return { error: 'Change tracking runs with real servers only (this is demo data).' };
    }
    const host = input.server ? findHost(fleet.hosts(), input.server) : undefined;
    if (input.server && !host) return { error: `There is no server "${input.server}".` };
    const until = input.until ? Date.parse(input.until) : Date.now();
    if (!Number.isFinite(until)) return { error: '"until" must be an ISO date and time.' };
    const hours = Math.min(Math.max(input.hours ?? 24, 1), 24 * 90);
    const since = until - hours * 3_600_000;
    const view = fleet.changes(since, until, host?.id ?? null, 300);
    const names = new Map(fleet.hosts().map((h) => [h.id, h.name]));
    return {
      window: { since: new Date(since).toISOString(), until: new Date(until).toISOString() },
      count: view.changes.length,
      changes: view.changes.map((c) => ({
        at: new Date(c.at).toISOString(),
        server: names.get(c.hostId) ?? c.hostId,
        kind: c.kind,
        what: c.subject,
        from: c.from,
        to: c.to,
        detail: c.detail,
        source: c.source,
      })),
      trackingSince: Object.fromEntries(
        Object.entries(view.trackingSince)
          .filter(([id]) => !host || id === host.id)
          .map(([id, at]) => [names.get(id) ?? id, new Date(at).toISOString()]),
      ),
      note:
        'Observed changes are differences between successive readings: containers and ports every minute or so, ' +
        'packages twice a day, reboots from uptime. Nothing before "trackingSince" is known.',
    };
  }

  /** Containers per server, from the latest container check, with the actions each allows. */
  listContainers(server?: string) {
    const { fleet } = this.options;
    const hosts = server
      ? [findHost(fleet.hosts(), server)].filter((h): h is Host => Boolean(h))
      : fleet.hosts();
    if (server && hosts.length === 0) return { error: `There is no server "${server}".` };
    return {
      servers: hosts.map((host) => {
        const snapshot = fleet.containers?.(host.id) ?? null;
        return {
          id: host.id,
          name: host.name,
          engine: snapshot ? snapshot.docker : 'not checked yet',
          checkedAt: snapshot ? new Date(snapshot.at).toISOString() : null,
          containers: (snapshot?.containers ?? []).map((c) => ({
            name: c.name,
            image: c.image,
            state: c.state,
            health: c.health,
            restarts: c.restarts,
            cpuPercent: c.cpuPercent,
            memory: c.memory,
            actions: actionsFor(c.state),
            vulnerabilities: vulnerabilitiesOf(
              c.imageId ? (fleet.imageScan?.(host.id, c.imageId) ?? null) : null,
              fleet.imageScanning?.() ?? true,
            ),
          })),
        };
      }),
    };
  }

  /**
   * Starts, stops, restarts, pauses or unpauses a container after the user
   * allows it on a card (stop, restart and pause ask even on a trusted
   * server), then reports what GRIDCITY verified afterwards.
   */
  async containerAction(input: ContainerActionInput): Promise<RunCommandResult> {
    const { fleet, gate, audit } = this.options;
    const perform = fleet.containerAction?.bind(fleet);
    if (fleet.demoMode() || !perform) {
      return refused('The app is showing demo data; there are no real containers.');
    }
    const action = input.action.trim().toLowerCase() as ContainerAction;
    if (!CONTAINER_ACTIONS.includes(action)) {
      return refused(
        `Unknown action "${input.action}". Use one of: ${CONTAINER_ACTIONS.join(', ')}.`,
      );
    }
    const container = input.container.trim();
    if (!isContainerRef(container)) return refused('That is not a container name or id.');
    const host = findHost(fleet.hosts(), input.server);
    if (!host) return refused(`There is no server "${input.server}".`);
    if (!fleet.isConnected(host.id)) {
      return refused(`${host.name} is not connected right now, so nothing can run on it.`);
    }
    const job: Job = {
      id: randomUUID(),
      serverName: host.name,
      needsInput: false,
      phase: 'asking',
      promise: Promise.resolve(refused('not started')),
      result: null,
    };
    const controller = new AbortController();
    const shown = `docker ${action} ${container}`;
    const verb = { stop: 'stops', pause: 'pauses', restart: 'restarts' } as const;
    job.promise = (async (): Promise<FinalResult> => {
      const outcome = await gate.request(
        {
          id: job.id,
          hostId: host.id,
          hostName: host.name,
          command: shown,
          reason: input.reason?.trim() || null,
          client: input.client,
          risk: DISRUPTIVE_CONTAINER_ACTIONS.has(action)
            ? `${verb[action as keyof typeof verb]} a running container`
            : null,
        },
        controller.signal,
      );
      if (!outcome.allowed) {
        audit?.append(
          'agent_command_denied',
          host.id,
          `${input.client} (${outcome.why}): ${shown}`,
        );
        return refused(
          outcome.why === 'denied'
            ? `The user denied it.${outcome.note ? ` The user said: "${outcome.note}"` : ''} Do not retry.`
            : 'Nobody allowed it, so nothing was done.',
        );
      }
      job.phase = 'running';
      try {
        const by = outcome.by === 'you' ? 'you' : 'trusted server';
        const result = await perform(
          host.id,
          container,
          action,
          `${input.client}, allowed by ${by}`,
        );
        const v = result.verification;
        const summary = !result.accepted
          ? `NOT DONE: the engine refused: ${result.error ?? 'unknown error'}`
          : v.verified
            ? `DONE and VERIFIED: ${v.detail}`
            : `The engine accepted it, but it is NOT VERIFIED: ${v.detail} Tell the user; do not claim it worked.`;
        const health = v.health ? `, health: ${v.health}` : '';
        return {
          state: 'done',
          serverId: host.id,
          exitCode: result.accepted && v.verified ? 0 : 1,
          stdout: `${summary}\nstate: ${v.state ?? 'unknown'}${health} (${result.engine}, ${(result.durationMs / 1000).toFixed(1)} s)`,
          stderr: '',
          note: outcome.note,
        };
      } catch (error) {
        return refused(`It could not be done on ${host.name}: ${(error as Error).message}`);
      }
    })();
    this.jobs.set(job.id, job);
    void job.promise.then((result) => {
      job.result = result;
      setTimeout(() => this.jobs.delete(job.id), RESULT_KEEP_MS).unref?.();
    });
    return this.await(job, input.signal, () => controller.abort());
  }

  /** Picks up a command that answered "waiting" earlier. */
  async waitForCommand(requestId: string, signal?: AbortSignal): Promise<RunCommandResult> {
    const job = this.jobs.get(requestId.trim());
    if (!job) {
      return refused(
        `There is no command waiting with request_id "${requestId}". It was already collected, ` +
          'or it finished more than 15 minutes ago.',
      );
    }
    return this.await(job, signal, () => this.options.gate.cancel(job.id));
  }

  /** Commands running right now. */
  get activity(): AgentActivity[] {
    return [...this.running.values()];
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Waits a while for the job; collects it when done, else answers "waiting". */
  private async await(
    job: Job,
    signal: AbortSignal | undefined,
    onAbort: () => void,
  ): Promise<RunCommandResult> {
    if (signal?.aborted) {
      onAbort();
      return refused('The request was cancelled before the user answered.');
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    const waited = await Promise.race([
      job.promise,
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), this.options.waitMs ?? DEFAULT_WAIT_MS);
      }),
      new Promise<'aborted'>((resolve) => {
        abortListener = () => resolve('aborted');
        signal?.addEventListener('abort', abortListener, { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (abortListener) signal?.removeEventListener('abort', abortListener);

    if (waited === 'aborted') {
      // Only an unanswered request is withdrawn; a running command finishes.
      if (job.phase === 'asking') onAbort();
      return refused('The request was cancelled before the user answered.');
    }
    if (waited === 'timeout') {
      return {
        state: 'waiting',
        requestId: job.id,
        serverName: job.serverName,
        phase: job.phase,
        needsInput: job.needsInput,
      };
    }
    this.jobs.delete(job.id);
    return waited;
  }

  private async execute(
    job: Job,
    host: Host,
    command: string,
    approvalInput: ApprovalInput | null,
    input: RunCommandInput,
    signal: AbortSignal,
  ): Promise<FinalResult> {
    const { fleet, gate, audit } = this.options;
    const outcome: ApprovalOutcome = await gate.request(
      {
        id: job.id,
        hostId: host.id,
        hostName: host.name,
        command,
        reason: input.reason?.trim() || null,
        client: input.client,
        input: approvalInput,
        // Only the field the app adds on its own for sudo is a password worth remembering.
        sudoPassword: approvalInput !== null && !input.input?.prompt.trim(),
        risk: commandRisk(command) ?? (input.risky ? 'the AI marked it as hard to undo' : null),
      },
      signal,
    );
    if (!outcome.allowed) {
      audit?.append(
        'agent_command_denied',
        host.id,
        `${input.client} (${outcome.why}${outcome.note ? ', with a note' : ''}): ${clip(command, 500)}`,
      );
      const said = outcome.note ? ` The user said: "${outcome.note}"` : '';
      const why = {
        denied: `The user denied this command.${said} Do not retry it; follow what the user said, or ask them in your chat what they want instead.`,
        timeout:
          'Nobody answered in the app within 5 minutes, so the command did not run. Ask the user in your chat whether they still want it.',
        cancelled: 'The request was cancelled before the user answered.',
      }[outcome.why];
      return refused(why);
    }

    const answer = outcome.answer;
    const toRun = answer && usesSudo(command) ? withSudoStdin(command) : command;
    const stdin = answer ? `${answer}\n` : '';
    const timeoutS = Math.min(
      Math.max(1, input.timeoutSeconds ?? DEFAULT_TIMEOUT_S),
      MAX_TIMEOUT_S,
    );
    const runId = this.nextRun++;
    job.phase = 'running';
    this.running.set(runId, { hostId: host.id, command, client: input.client });
    this.changed();
    const by = outcome.by === 'you' ? 'you' : 'trusted server';
    const extras = [answer ? 'with your input' : '', outcome.note ? 'with a note' : '']
      .filter(Boolean)
      .join(', ');
    try {
      const result = await fleet.exec(host.id, toRun, timeoutS * 1000, stdin);
      if (answer && SUDO_REJECTED.test(result.stderr)) {
        gate.forgetSudoPassword(host.id); // a saved password is wrong: ask next time
      }
      audit?.append(
        'agent_command_run',
        host.id,
        `${input.client}, allowed by ${by}${extras ? ` (${extras})` : ''}: ${clip(toRun, 500)} → exit ${result.exitCode ?? '?'}`,
      );
      return {
        state: 'done',
        serverId: host.id,
        exitCode: result.exitCode,
        stdout: headAndTail(hide(result.stdout, answer)),
        stderr: headAndTail(hide(result.stderr, answer)),
        note: outcome.note,
      };
    } catch (error) {
      const message = hide((error as Error).message, answer);
      audit?.append(
        'agent_command_run',
        host.id,
        `${input.client}: ${clip(toRun, 500)} → failed: ${message}`,
      );
      return refused(`The command could not finish on ${host.name}: ${message}`);
    } finally {
      this.running.delete(runId);
      this.changed();
    }
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function refused(reason: string): FinalResult {
  return { state: 'refused', reason };
}

/** A command that echoes its input must not hand the password to the AI. */
function hide(text: string, answer: string | null): string {
  if (!answer || answer.trim().length < 3) return text;
  return text.split(answer).join('••••••');
}

function findHost(hosts: readonly Host[], wanted: string): Host | undefined {
  const key = wanted.trim().toLowerCase();
  return (
    hosts.find((host) => host.id.toLowerCase() === key) ??
    hosts.find((host) => host.name.toLowerCase() === key) ??
    hosts.find((host) => host.address.toLowerCase() === key)
  );
}

function findResource(resources: readonly Resource[], wanted: string): Resource | undefined {
  const key = wanted.trim().toLowerCase();
  return resources.find(
    (resource) => resource.id.toLowerCase() === key || resource.name.toLowerCase() === key,
  );
}

function summarize(host: Host, state: HostState | undefined, connected: boolean): ServerSummary {
  const services = state?.services ?? null;
  const percent = (used: number, total: number) =>
    total > 0 ? Math.round((used / total) * 100) : null;
  return {
    id: host.id,
    name: host.name,
    address: host.address,
    user: host.user,
    district: host.district,
    tags: [...host.tags],
    connected,
    status: state?.status ?? 'unknown',
    statusReason: state?.statusReason ?? null,
    os: state?.os ?? null,
    cpuPercent: state?.cpuPercent == null ? null : Math.round(state.cpuPercent),
    memoryPercent: state?.memory ? percent(state.memory.usedBytes, state.memory.totalBytes) : null,
    disks: (state?.disks ?? []).map(
      (disk) => `${disk.mount} ${percent(disk.usedBytes, disk.totalBytes) ?? '?'}%`,
    ),
    uptimeHours: state?.uptimeSeconds == null ? null : Math.round(state.uptimeSeconds / 3600),
    listeningPorts: services
      ? services.listening.map((p) => `${p.port}/${p.protocol}${p.process ? ` ${p.process}` : ''}`)
      : null,
    containers: services?.containers
      ? services.containers.map((c) => `${c.name} (${c.image}) ${c.state}: ${c.status}`)
      : null,
    failedUnits: services?.failedUnits ?? null,
    rebootRequired: services?.rebootRequired ?? null,
    pendingUpdates:
      services?.pendingUpdates == null
        ? null
        : `${services.pendingUpdates} (${services.pendingSecurityUpdates ?? 0} security)`,
  };
}

function summarizeResource(resource: Resource, state: ResourceState | undefined): ResourceSummary {
  const metrics: Record<string, string> = {};
  for (const metric of state?.metrics ?? []) metrics[metric.label] = formatMetric(metric);
  return {
    id: resource.id,
    name: resource.name,
    kind: resource.kind,
    engine: resource.engine,
    district: resource.district,
    tags: [...resource.tags],
    target: resource.target,
    status: state?.status ?? 'unknown',
    statusReason: state?.statusReason ?? null,
    stale: state?.stale ?? false,
    lastSeen: state?.lastSeenAt == null ? null : new Date(state.lastSeenAt).toISOString(),
    metrics,
    error: state?.error ?? null,
  };
}

const UNIT_SUFFIX: Record<ResourceMetric['unit'], string> = {
  percent: '%',
  bytes: ' bytes',
  perSec: '/s',
  perHour: '/h',
  count: '',
  seconds: ' s',
  ms: ' ms',
  bytesPerHour: ' bytes/h',
  days: ' days',
  text: '',
};

const BYTE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;

/** 21474836480 -> "20 GiB": what the app shows, not a number for the AI to divide. */
function bytesText(bytes: number): string {
  let value = Math.abs(bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const decimals = unit === 0 || value >= 100 || Number.isInteger(value) ? 0 : 1;
  return `${bytes < 0 ? '-' : ''}${value.toFixed(decimals)} ${BYTE_UNITS[unit]}`;
}

export function formatMetric(metric: ResourceMetric): string {
  if (metric.unit === 'text') return metric.text ?? 'unknown';
  if (metric.value == null) return 'unknown';
  const atLeast = metric.atLeast ? '≥ ' : '';
  if (metric.unit === 'bytes') return `${atLeast}${bytesText(metric.value)}`;
  if (metric.unit === 'bytesPerHour') {
    return `${metric.value < 0 ? '' : '+'}${bytesText(metric.value)}/h`;
  }
  const value = Number.isInteger(metric.value) ? metric.value : Number(metric.value.toFixed(2));
  return `${metric.atLeast ? '≥ ' : ''}${value}${UNIT_SUFFIX[metric.unit]}`;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function headAndTail(text: string): string {
  if (text.length <= OUTPUT_HEAD_CHARS + OUTPUT_TAIL_CHARS) return text;
  const dropped = text.length - OUTPUT_HEAD_CHARS - OUTPUT_TAIL_CHARS;
  return `${text.slice(0, OUTPUT_HEAD_CHARS)}\n… [${dropped} characters cut] …\n${text.slice(-OUTPUT_TAIL_CHARS)}`;
}

/** A scan's counts for the AI, or why there are none. */
function vulnerabilitiesOf(scan: ImageScan | null, scanningOn: boolean) {
  if (!scan)
    return scanningOn
      ? 'not scanned yet (needs Trivy on the server: see list_engines)'
      : 'not scanned: image scanning is switched off (Settings → Engines)';
  if (scan.error) return `scan failed: ${scan.error}`;
  return {
    scannedAt: new Date(scan.scannedAt).toISOString(),
    critical: scan.counts.CRITICAL,
    high: scan.counts.HIGH,
    medium: scan.counts.MEDIUM,
    low: scan.counts.LOW,
    withFix: scan.fixable,
    worst: scan.vulnerabilities
      .slice(0, 5)
      .map(
        (v) => `${v.id} ${v.severity} ${v.pkg} ${v.installed}${v.fixed ? ` -> ${v.fixed}` : ''}`,
      ),
  };
}
