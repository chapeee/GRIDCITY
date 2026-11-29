/**
 * Container operations: the GRIDCITY model for acting on a container, shared
 * by the server's container adapters (Docker, Podman) and the browser. The
 * browser never sees an engine's own API format.
 */

/** Actions GRIDCITY can take on a container. Removing a container is deliberately not one. */
export const CONTAINER_ACTIONS = ['start', 'stop', 'restart', 'pause', 'unpause'] as const;
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number];

/**
 * Actions that interrupt a running service. They always ask an AI agent's user
 * (even on a server marked "allow all") and ask for a confirmation in the app.
 */
export const DISRUPTIVE_CONTAINER_ACTIONS: ReadonlySet<ContainerAction> = new Set([
  'stop',
  'restart',
  'pause',
]);

/** A container name or id as Docker and Podman accept it: nothing a shell could read as syntax. */
export const CONTAINER_REF = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;

export function isContainerRef(value: string): boolean {
  return CONTAINER_REF.test(value);
}

/** Which state proves an action worked. */
export function expectedState(action: ContainerAction): string {
  switch (action) {
    case 'stop':
      return 'exited';
    case 'pause':
      return 'paused';
    default:
      return 'running';
  }
}

/** The actions that make sense for a container in this state. */
export function actionsFor(state: string): ContainerAction[] {
  switch (state) {
    case 'running':
      return ['restart', 'stop', 'pause'];
    case 'paused':
      return ['unpause', 'stop'];
    case 'restarting':
      return ['stop', 'restart'];
    default:
      // created, exited, dead
      return ['start'];
  }
}

/** What GRIDCITY saw after an action: it never reports success it did not observe. */
export interface ContainerVerification {
  /** The container reached the expected state (and, with a health check, is not unhealthy). */
  verified: boolean;
  state: string | null;
  health: string | null;
  /** One plain sentence: what was checked and what was seen. */
  detail: string;
}

export interface ContainerActionResult {
  hostId: string;
  container: string;
  action: ContainerAction;
  /** The engine accepted the command. */
  accepted: boolean;
  /** The engine's own error when it refused. */
  error: string | null;
  verification: ContainerVerification;
  durationMs: number;
  /** Which engine ran it: "docker" or "podman". */
  engine: string;
}

/** A container's configuration without its secrets (environment values are never sent). */
export interface ContainerDetails {
  id: string;
  name: string;
  image: string;
  imageId: string;
  created: number | null;
  state: string;
  health: string | null;
  /** The last health check outputs, newest last. */
  healthLog: { at: number | null; exitCode: number; output: string }[];
  startedAt: number | null;
  finishedAt: number | null;
  exitCode: number;
  restartCount: number;
  restartPolicy: string;
  command: string;
  ports: { container: string; host: string | null }[];
  mounts: { source: string; destination: string; mode: string; type: string }[];
  networks: string[];
  /** Variable names only. */
  envNames: string[];
  /** docker compose project and service, when it was started by compose. */
  compose: { project: string; service: string } | null;
  labels: Record<string, string>;
  engine: string;
}

export interface ContainerLogs {
  container: string;
  lines: string[];
  /** The output hit the size cap and shows the newest part. */
  truncated: boolean;
  engine: string;
}
