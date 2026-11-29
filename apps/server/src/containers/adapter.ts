import type {
  ContainerAction,
  ContainerActionResult,
  ContainerDetails,
  ContainerLogs,
} from '@app/shared';

/** How far back container logs are read. */
export const LOG_SINCE = ['15m', '1h', '6h', '24h'] as const;
export type LogSince = (typeof LOG_SINCE)[number];

export interface LogRequest {
  /** Newest lines to return (capped at 2000). */
  tail: number;
  since?: LogSince;
}

/**
 * One container engine on one server (Docker or Podman today). Routes, the
 * MCP tools and the UI only talk to this contract, so another engine (the
 * Docker Engine API over a socket, containerd, a Kubernetes adapter) can be
 * added without touching them. Every method checks its inputs: a container
 * reference that is not a plain name or id is refused before anything runs.
 */
export interface ContainerAdapter {
  /** "docker" or "podman" once detected; null when neither can be used. */
  engine(): Promise<string | null>;
  inspect(container: string): Promise<ContainerDetails>;
  logs(container: string, request: LogRequest): Promise<ContainerLogs>;
  /** Runs the action, then watches the container until the result is proven (or not). */
  perform(container: string, action: ContainerAction): Promise<ContainerActionResult>;
}

/** A refusal or failure the caller can show as is. */
export class ContainerError extends Error {
  constructor(
    message: string,
    /** HTTP status that fits: 400 bad input, 404 unknown container, 409 no engine, 502 engine failed. */
    readonly status: 400 | 404 | 409 | 502,
  ) {
    super(message);
  }
}
