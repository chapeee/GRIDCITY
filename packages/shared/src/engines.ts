/**
 * Engine registry: which specialised tools GRIDCITY can use on each server,
 * what each one can do with this SSH user's rights, and how healthy that
 * integration is. Every feature asks the registry for a capability instead
 * of assuming an engine is there (or allowed).
 */

export type EngineCategory =
  'containers' | 'orchestration' | 'security' | 'logs' | 'system' | 'backup';

/**
 * - active: installed and usable by this SSH user
 * - denied: installed, but this user lacks the rights it needs
 * - missing: not installed
 * - degraded: usable, but something is off (an old version, no cluster)
 * - error: the probe could not run or the engine failed
 */
export type EngineStatus = 'active' | 'denied' | 'missing' | 'degraded' | 'error';

/** What an engine lets GRIDCITY do. Read and write capabilities are always separate. */
export type EngineCapability =
  | 'container.read'
  | 'container.logs'
  | 'container.write'
  | 'image.scan'
  | 'pods.read'
  | 'security.decisions.read'
  | 'security.bans.read'
  | 'logs.journal.read'
  | 'services.read'
  | 'backup.snapshots.read';

/** A connector manifest: everything a user should know before relying on an engine. */
export interface EngineManifest {
  id: string;
  name: string;
  category: EngineCategory;
  /** How GRIDCITY talks to it. */
  integration: string;
  /** Every capability it can provide when fully usable. */
  capabilities: EngineCapability[];
  /** What the SSH user needs for the full set. */
  permissions: string;
  /** What GRIDCITY reads through it (nothing leaves your machine). */
  dataCollected: string;
  licence: string;
  homepage: string;
  /** Rough cost of what GRIDCITY runs through it, on the server. */
  resources: string;
  security: string;
  install: string;
  /** Manifest version: bumps when the probe or the capabilities change. */
  version: string;
}

export interface EngineRecord {
  engineId: string;
  status: EngineStatus;
  version: string | null;
  /** Capabilities usable right now with this user's rights. */
  capabilities: EngineCapability[];
  /** Why it is denied, degraded or failing, and what to do. */
  note: string | null;
  /** When this engine was last seen working (survives restarts). */
  lastSuccessAt: number | null;
}

export interface ServerEngines {
  hostId: string;
  hostName: string;
  /** When the last probe answered (null: never). */
  checkedAt: number | null;
  /** The probe itself failed or the circuit is open. */
  probeError: string | null;
  /** Probes are paused after repeated failures until this time (the circuit is open). */
  pausedUntil: number | null;
  engines: EngineRecord[];
}

export interface EnginesView {
  servers: ServerEngines[];
  catalog: EngineManifest[];
  demo: boolean;
}

export function hasCapability(
  server: ServerEngines | undefined | null,
  capability: EngineCapability,
): boolean {
  return Boolean(
    server?.engines.some(
      (engine) =>
        (engine.status === 'active' || engine.status === 'degraded') &&
        engine.capabilities.includes(capability),
    ),
  );
}

export const ENGINE_CATALOG: readonly EngineManifest[] = [
  {
    id: 'docker',
    name: 'Docker',
    category: 'containers',
    integration: 'Docker CLI over SSH (no socket or port exposed)',
    capabilities: ['container.read', 'container.logs', 'container.write'],
    permissions: 'membership of the "docker" group, or sudo for docker without a password',
    dataCollected:
      'container names, images, states, health, restarts, CPU and memory; logs on request',
    licence: 'Apache-2.0 (Moby / Docker CLI)',
    homepage: 'https://docs.docker.com/engine/',
    resources: 'one short CLI call per minute; negligible',
    security:
      'docker group membership is root-equivalent on that server; GRIDCITY never removes containers',
    install: 'https://docs.docker.com/engine/install/',
    version: '1',
  },
  {
    id: 'podman',
    name: 'Podman',
    category: 'containers',
    integration: 'Podman CLI over SSH (Docker-compatible commands)',
    capabilities: ['container.read', 'container.logs', 'container.write'],
    permissions: "the SSH user's own (rootless) containers",
    dataCollected: 'container names, images, states, health; logs on request',
    licence: 'Apache-2.0',
    homepage: 'https://podman.io',
    resources: 'one short CLI call per action; negligible',
    security: "rootless by default: only the SSH user's containers are visible",
    install: 'https://podman.io/docs/installation',
    version: '1',
  },
  {
    id: 'kubernetes',
    name: 'Kubernetes (kubectl)',
    category: 'orchestration',
    integration: "kubectl on the server, with that user's kubeconfig",
    capabilities: ['pods.read'],
    permissions: 'a kubeconfig that may list pods',
    dataCollected: 'pod phases, restarts and waiting reasons',
    licence: 'Apache-2.0',
    homepage: 'https://kubernetes.io/docs/reference/kubectl/',
    resources: 'one API list call per minute',
    security: 'read-only; GRIDCITY never applies or deletes cluster resources on its own',
    install: 'https://kubernetes.io/docs/tasks/tools/',
    version: '1',
  },
  {
    id: 'trivy',
    name: 'Trivy',
    category: 'security',
    integration: 'Trivy CLI over SSH, JSON output (headless)',
    capabilities: ['image.scan'],
    permissions: 'Docker or Podman access to read the images',
    dataCollected:
      'known vulnerabilities (CVE ids, severity, fixed version) in the images of running containers',
    licence: 'Apache-2.0',
    homepage: 'https://trivy.dev',
    resources:
      'about 200–500 MB RAM and one CPU core while scanning one image (run at low priority, one image at a time, only when the image changed); its database needs ~1 GB disk',
    security:
      'downloads its vulnerability database from the internet (ghcr.io) on the server; scans read images only',
    install: 'https://trivy.dev/latest/getting-started/installation/',
    version: '1',
  },
  {
    id: 'crowdsec',
    name: 'CrowdSec',
    category: 'security',
    integration: 'cscli over SSH, JSON output',
    capabilities: ['security.decisions.read'],
    permissions: 'root, or sudo for cscli without a password',
    dataCollected: 'active decisions (blocked addresses) and alerts',
    licence: 'MIT',
    homepage: 'https://www.crowdsec.net',
    resources: 'one short CLI call per minute',
    security: 'read-only',
    install: 'https://docs.crowdsec.net/docs/getting_started/install_crowdsec',
    version: '1',
  },
  {
    id: 'fail2ban',
    name: 'Fail2ban',
    category: 'security',
    integration: 'fail2ban-client over SSH',
    capabilities: ['security.bans.read'],
    permissions: 'root, or sudo for fail2ban-client without a password',
    dataCollected: 'jails and banned addresses',
    licence: 'GPL-2.0 (run as a separate program, never linked)',
    homepage: 'https://github.com/fail2ban/fail2ban',
    resources: 'one short CLI call per minute',
    security: 'read-only; unbanning is a command you approve',
    install: 'https://github.com/fail2ban/fail2ban#installation',
    version: '1',
  },
  {
    id: 'journald',
    name: 'systemd journal',
    category: 'logs',
    integration: 'journalctl over SSH',
    capabilities: ['logs.journal.read'],
    permissions: 'membership of the "systemd-journal" or "adm" group (or root)',
    dataCollected: 'log lines matching a search you run',
    licence: 'LGPL-2.1+ (run as a separate program)',
    homepage: 'https://www.freedesktop.org/software/systemd/man/journalctl.html',
    resources: 'only when you search',
    security: 'read-only',
    install: 'part of systemd',
    version: '1',
  },
  {
    id: 'systemd',
    name: 'systemd',
    category: 'system',
    integration: 'systemctl over SSH',
    capabilities: ['services.read'],
    permissions: 'any user',
    dataCollected: 'failed units',
    licence: 'LGPL-2.1+ (run as a separate program)',
    homepage: 'https://systemd.io',
    resources: 'negligible',
    security: 'read-only',
    install: 'part of most Linux distributions',
    version: '1',
  },
  {
    id: 'restic',
    name: 'restic',
    category: 'backup',
    integration: 'restic CLI over SSH, JSON output',
    capabilities: ['backup.snapshots.read'],
    permissions: "the repository password in that user's environment",
    dataCollected: 'whether restic is installed (repositories are configured in the Backup Center)',
    licence: 'BSD-2-Clause',
    homepage: 'https://restic.net',
    resources: 'negligible for the check',
    security: 'GRIDCITY never reads repository passwords from the server',
    install: 'https://restic.readthedocs.io/en/stable/020_installation.html',
    version: '1',
  },
];
