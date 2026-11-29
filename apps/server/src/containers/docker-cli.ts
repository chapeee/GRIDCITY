import {
  expectedState,
  isContainerRef,
  type ContainerAction,
  type ContainerActionResult,
  type ContainerDetails,
  type ContainerLogs,
  type ContainerVerification,
} from '@app/shared';
import { ContainerError, type ContainerAdapter, type LogRequest } from './adapter';

/** The live SSH connection of a server (HostConnection). */
export interface ContainerRunner {
  exec(
    command: string,
    stdin: string,
    timeoutMs: number,
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }>;
}

export interface DockerCliOptions {
  runner: ContainerRunner;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long an action is watched before GRIDCITY says it could not prove it (default 20 s). */
  verifyMs?: number;
  /** With a health check that is still "starting", watch this long instead (default 60 s). */
  healthVerifyMs?: number;
  /** After the expected state is seen, look once more after this long: it must still hold. */
  settleMs?: number;
}

/** Which CLI can reach a container engine, with this user's rights. Read-only. */
export const DETECT_ENGINE = `export LC_ALL=C
if command -v docker >/dev/null 2>&1 && docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then echo 'engine docker'
elif command -v docker >/dev/null 2>&1 && sudo -n docker version --format '{{.Server.Version}}' >/dev/null 2>&1; then echo 'engine sudo -n docker'
elif command -v podman >/dev/null 2>&1 && podman version >/dev/null 2>&1; then echo 'engine podman'
elif command -v docker >/dev/null 2>&1; then echo 'engine denied'
else echo 'engine none'; fi
`;

const ENGINE_TTL_MS = 5 * 60_000;
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const ZERO_TIME = /^0001-01-01/;

const time = (value: unknown): number | null => {
  if (typeof value !== 'string' || ZERO_TIME.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const quote = (ref: string) => `'${ref}'`;

/** Labels and arguments sometimes carry credentials: keep the key, hide the value. */
const SECRETISH = /pass|secret|token|apikey|api_key|credential|private|auth/i;
export function redactArgument(arg: string): string {
  return arg.replace(
    /^(--?[\w.-]*(?:pass|secret|token|key|credential|auth)[\w.-]*)([=:])(.+)$/i,
    '$1$2•••',
  );
}

interface RawInspect {
  Id?: string;
  Name?: string;
  Created?: string;
  Path?: string;
  Args?: string[];
  Image?: string;
  ImageName?: string;
  RestartCount?: number;
  State?: {
    Status?: string;
    ExitCode?: number;
    StartedAt?: string;
    FinishedAt?: string;
    Health?: RawHealth;
    Healthcheck?: RawHealth;
  };
  Config?: { Image?: string; Env?: string[]; Labels?: Record<string, string> | null };
  HostConfig?: { RestartPolicy?: { Name?: string } };
  Mounts?: { Type?: string; Source?: string; Destination?: string; Mode?: string; RW?: boolean }[];
  NetworkSettings?: {
    Ports?: Record<string, { HostIp?: string; HostPort?: string }[] | null> | null;
    Networks?: Record<string, unknown> | null;
  };
}
interface RawHealth {
  Status?: string;
  Log?: { Start?: string; ExitCode?: number; Output?: string }[] | null;
}

/** `docker inspect` (or `podman inspect`) JSON as GRIDCITY's model, without secrets. */
export function parseInspect(json: string, engine: string): ContainerDetails | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const raw = (Array.isArray(parsed) ? parsed[0] : parsed) as RawInspect | undefined;
  if (!raw || typeof raw !== 'object' || !raw.Id) return null;
  const health = raw.State?.Health ?? raw.State?.Healthcheck;
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw.Config?.Labels ?? {})) {
    labels[key] = SECRETISH.test(key) ? '•••' : String(value);
  }
  const project = labels['com.docker.compose.project'];
  const service = labels['com.docker.compose.service'];
  const ports: ContainerDetails['ports'] = [];
  for (const [containerPort, bindings] of Object.entries(raw.NetworkSettings?.Ports ?? {})) {
    if (!bindings || bindings.length === 0) ports.push({ container: containerPort, host: null });
    else
      for (const binding of bindings)
        ports.push({
          container: containerPort,
          host: `${binding.HostIp || '0.0.0.0'}:${binding.HostPort ?? '?'}`,
        });
  }
  return {
    id: raw.Id.slice(0, 12),
    name: (raw.Name ?? '').replace(/^\//, ''),
    image: raw.Config?.Image ?? raw.ImageName ?? '',
    imageId: raw.Image ?? '',
    created: time(raw.Created),
    state: raw.State?.Status ?? 'unknown',
    health: health?.Status || null,
    healthLog: (health?.Log ?? []).slice(-3).map((entry) => ({
      at: time(entry.Start),
      exitCode: entry.ExitCode ?? 0,
      output: (entry.Output ?? '').trim().slice(0, 500),
    })),
    startedAt: time(raw.State?.StartedAt),
    finishedAt: time(raw.State?.FinishedAt),
    exitCode: raw.State?.ExitCode ?? 0,
    restartCount: raw.RestartCount ?? 0,
    restartPolicy: raw.HostConfig?.RestartPolicy?.Name || 'no',
    command: [raw.Path ?? '', ...(raw.Args ?? []).map(redactArgument)].join(' ').trim(),
    ports,
    mounts: (raw.Mounts ?? []).map((m) => ({
      source: m.Source ?? '',
      destination: m.Destination ?? '',
      mode: m.RW === false ? 'ro' : 'rw',
      type: m.Type ?? 'bind',
    })),
    networks: Object.keys(raw.NetworkSettings?.Networks ?? {}),
    envNames: (raw.Config?.Env ?? []).map((entry) => entry.split('=')[0] ?? '').filter(Boolean),
    compose: project && service ? { project, service } : null,
    labels,
    engine,
  };
}

/**
 * Docker or Podman through its CLI over the server's SSH connection (the
 * same rights as the SSH user; `sudo -n` only when it needs no password).
 * Nothing is installed on the server and no port is opened.
 */
export class DockerCliAdapter implements ContainerAdapter {
  private detected: { prefix: string | null; at: number; denied: boolean } | null = null;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: DockerCliOptions) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async engine(): Promise<string | null> {
    const prefix = await this.prefix();
    return prefix ? prefix.replace('sudo -n ', '') : null;
  }

  async inspect(container: string): Promise<ContainerDetails> {
    const prefix = await this.require(container);
    const { stdout, stderr, exitCode } = await this.options.runner.exec(
      `${prefix} inspect ${quote(container)}`,
      '',
      20_000,
    );
    if (exitCode !== 0) throw this.failure(container, stderr);
    const details = parseInspect(stdout, this.engineName(prefix));
    if (!details) throw new ContainerError('The engine answered something unreadable.', 502);
    return details;
  }

  async logs(container: string, request: LogRequest): Promise<ContainerLogs> {
    const prefix = await this.require(container);
    const tail = Math.max(1, Math.min(Math.floor(request.tail) || 200, 2000));
    const since = request.since ? ` --since ${request.since}` : '';
    const { stdout, stderr, exitCode } = await this.options.runner.exec(
      `${prefix} logs --timestamps --tail ${tail}${since} ${quote(container)} 2>&1 | tail -c ${MAX_LOG_BYTES}`,
      '',
      30_000,
    );
    // The pipe hides the engine's exit code; an unknown container still says so.
    if (
      exitCode !== 0 ||
      /^Error(?: response from daemon)?:.*(?:No such container|no container with name)/im.test(
        stdout,
      )
    ) {
      throw this.failure(container, stderr || stdout);
    }
    const truncated = Buffer.byteLength(stdout) >= MAX_LOG_BYTES;
    const lines = stdout.replace(/\r\n/g, '\n').split('\n');
    if (truncated) lines.shift(); // cut mid-line
    while (lines.length > 0 && lines.at(-1) === '') lines.pop();
    return { container, lines, truncated, engine: this.engineName(prefix) };
  }

  async perform(container: string, action: ContainerAction): Promise<ContainerActionResult> {
    const prefix = await this.require(container);
    const engine = this.engineName(prefix);
    const started = this.now();
    const before = await this.state(prefix, container);
    if (!before)
      throw new ContainerError(`There is no container "${container}" on this server.`, 404);
    const run = await this.options.runner.exec(
      `${prefix} ${action} ${quote(container)}`,
      '',
      90_000,
    );
    const base = { container, action, engine };
    if (run.exitCode !== 0) {
      const error = (run.stderr || run.stdout).trim().split('\n').at(-1) || 'the engine refused';
      return {
        ...base,
        hostId: '',
        accepted: false,
        error: error.slice(0, 500),
        verification: {
          verified: false,
          state: before.state,
          health: before.health,
          detail: `Not done: ${error.slice(0, 300)}`,
        },
        durationMs: this.now() - started,
      };
    }
    const verification = await this.verify(prefix, container, action, before);
    return {
      ...base,
      hostId: '',
      accepted: true,
      error: null,
      verification,
      durationMs: this.now() - started,
    };
  }

  /**
   * Watches the container after an action. Success means the expected state
   * was seen, still held a moment later, a restart really started a new run,
   * and a health check (if the image has one) is not unhealthy.
   */
  private async verify(
    prefix: string,
    container: string,
    action: ContainerAction,
    before: { state: string; health: string | null; startedAt: string },
  ): Promise<ContainerVerification> {
    const expected = expectedState(action);
    const start = this.now();
    let deadline = start + (this.options.verifyMs ?? 20_000);
    const healthDeadline = start + (this.options.healthVerifyMs ?? 60_000);
    let last: { state: string; health: string | null; startedAt: string } | null = before;
    let settledOnce = false;
    for (;;) {
      await this.sleep(settledOnce ? (this.options.settleMs ?? 3000) : 1000);
      const seen = await this.state(prefix, container);
      // Health only matters for a container that should be running.
      last = seen && expected !== 'running' ? { ...seen, health: null } : seen;
      if (!last) {
        return {
          verified: false,
          state: null,
          health: null,
          detail: 'The container disappeared after the action.',
        };
      }
      const newRun = action !== 'restart' || last.startedAt !== before.startedAt;
      const reached = last.state === expected && newRun;
      if (reached && last.health === 'starting' && this.now() < healthDeadline) {
        deadline = healthDeadline; // the image has a health check: wait for its verdict
        settledOnce = false;
      } else if (reached && last.health === 'unhealthy') {
        return {
          verified: false,
          state: last.state,
          health: last.health,
          detail: `It is ${last.state}, but its health check says unhealthy.`,
        };
      } else if (reached && settledOnce) {
        const health = last.health ? ` and ${last.health}` : '';
        return {
          verified: true,
          state: last.state,
          health: last.health,
          detail: `Seen ${last.state}${health}, and still ${last.state} ${Math.round((this.options.settleMs ?? 3000) / 1000)} s later.`,
        };
      } else if (reached) {
        settledOnce = true; // look once more: a container that crashes at once is not "started"
        continue;
      } else if (settledOnce) {
        return {
          verified: false,
          state: last.state,
          health: last.health,
          detail: `It reached ${expected} but did not stay there: now ${last.state}.`,
        };
      }
      if (this.now() >= deadline) {
        const waited = Math.round((this.now() - start) / 1000);
        return {
          verified: false,
          state: last.state,
          health: last.health,
          detail:
            last.health === 'starting'
              ? `Running, but its health check was still starting after ${waited} s.`
              : `Expected ${expected}, still ${last.state} after ${waited} s.`,
        };
      }
    }
  }

  private async state(
    prefix: string,
    container: string,
  ): Promise<{ state: string; health: string | null; startedAt: string } | null> {
    const { stdout, exitCode } = await this.options.runner.exec(
      `${prefix} inspect --format '{{.State.Status}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.State.StartedAt}}' ${quote(container)}`,
      '',
      20_000,
    );
    if (exitCode !== 0) return null;
    const [state, health, startedAt] = stdout.trim().split('|');
    return { state: state || 'unknown', health: health || null, startedAt: startedAt ?? '' };
  }

  private async require(container: string): Promise<string> {
    if (!isContainerRef(container)) {
      throw new ContainerError('That is not a container name or id.', 400);
    }
    const prefix = await this.prefix();
    if (prefix) return prefix;
    throw new ContainerError(
      this.detected?.denied
        ? 'Docker is installed, but this SSH user may not use it: add the user to the "docker" group (or allow sudo for docker without a password).'
        : 'Neither Docker nor Podman is reachable on this server.',
      409,
    );
  }

  private async prefix(): Promise<string | null> {
    if (this.detected && this.now() - this.detected.at < ENGINE_TTL_MS) return this.detected.prefix;
    const { stdout } = await this.options.runner.exec('sh -s', DETECT_ENGINE, 20_000);
    const found = /^engine (.+)$/m.exec(stdout)?.[1]?.trim() ?? 'none';
    const usable = found !== 'none' && found !== 'denied';
    this.detected = { prefix: usable ? found : null, at: this.now(), denied: found === 'denied' };
    return this.detected.prefix;
  }

  private engineName(prefix: string): string {
    return prefix.replace('sudo -n ', '');
  }

  private failure(container: string, stderr: string): ContainerError {
    if (/no such (container|object)|no container with name/i.test(stderr)) {
      return new ContainerError(`There is no container "${container}" on this server.`, 404);
    }
    return new ContainerError(
      `The engine failed: ${stderr.trim().split('\n').at(-1)?.slice(0, 300) || 'no output'}`,
      502,
    );
  }
}
