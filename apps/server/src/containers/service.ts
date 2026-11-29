import type {
  ContainerAction,
  ContainerActionResult,
  ContainerDetails,
  ContainerLogs,
} from '@app/shared';
import type { AuditLog } from '../storage/audit-log';
import { ContainerError, type ContainerAdapter, type LogRequest } from './adapter';
import { DockerCliAdapter, type ContainerRunner } from './docker-cli';

export interface ContainerServiceOptions {
  /** The connected SSH session of a server, or undefined while it is not connected. */
  runnerFor(hostId: string): ContainerRunner | undefined;
  hostName(hostId: string): string | null;
  audit?: Pick<AuditLog, 'append'>;
  /** An action changed a server's containers: look again so the city shows it. */
  onChanged?(hostId: string, result: ContainerActionResult): void;
  /** Builds the adapter for a connection (tests swap it). */
  createAdapter?(runner: ContainerRunner): ContainerAdapter;
}

/**
 * The one place container operations go through, for the HTTP routes and
 * the AI tools alike: picks the server's adapter, allows one action per
 * container at a time, and writes every action and its verified outcome to
 * the audit log.
 */
export class ContainerService {
  private readonly adapters = new Map<
    string,
    { runner: ContainerRunner; adapter: ContainerAdapter }
  >();
  private readonly busy = new Set<string>();

  constructor(private readonly options: ContainerServiceOptions) {}

  async inspect(hostId: string, container: string): Promise<ContainerDetails> {
    return this.adapter(hostId).inspect(container);
  }

  async logs(hostId: string, container: string, request: LogRequest): Promise<ContainerLogs> {
    return this.adapter(hostId).logs(container, request);
  }

  /** `by` says who asked: "you" in the app, or the AI client after the user allowed it. */
  async perform(
    hostId: string,
    container: string,
    action: ContainerAction,
    by: string,
  ): Promise<ContainerActionResult> {
    const adapter = this.adapter(hostId);
    const key = `${hostId}/${container}`;
    if (this.busy.has(key)) {
      throw new ContainerError(
        `${container} is already being changed; wait for that to finish.`,
        409,
      );
    }
    this.busy.add(key);
    try {
      const result = { ...(await adapter.perform(container, action)), hostId };
      const outcome = !result.accepted
        ? `refused (${result.error ?? 'error'})`
        : result.verification.verified
          ? `verified ${result.verification.state}`
          : `NOT verified: ${result.verification.detail}`;
      this.options.audit?.append(
        'container_action',
        hostId,
        `${action} ${container} (${result.engine}) by ${by}: ${outcome} in ${(result.durationMs / 1000).toFixed(1)} s`,
      );
      if (result.accepted) this.options.onChanged?.(hostId, result);
      return result;
    } finally {
      this.busy.delete(key);
    }
  }

  private adapter(hostId: string): ContainerAdapter {
    const runner = this.options.runnerFor(hostId);
    if (!runner) {
      const name = this.options.hostName(hostId);
      throw new ContainerError(
        name ? `${name} is not connected right now.` : `There is no server "${hostId}".`,
        name ? 409 : 404,
      );
    }
    const cached = this.adapters.get(hostId);
    // A new connection (reconnect, hosts.yaml reload) gets a fresh engine detection.
    if (cached && cached.runner === runner) return cached.adapter;
    const adapter = this.options.createAdapter?.(runner) ?? new DockerCliAdapter({ runner });
    this.adapters.set(hostId, { runner, adapter });
    return adapter;
  }
}
