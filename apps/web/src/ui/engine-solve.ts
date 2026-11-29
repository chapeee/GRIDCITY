import type { EngineManifest, EngineRecord, ServerEngines } from '@app/shared';

/**
 * Whether an AI agent can sensibly be asked to fix this engine: any problem
 * with an installed one, and a missing one only when it installs on its own
 * (systemd and journald come with the OS; there is nothing to install).
 */
export function canSolve(engine: EngineRecord, manifest: EngineManifest | undefined): boolean {
  if (!SOLVABLE.has(engine.status)) return false;
  return engine.status !== 'missing' || /^https?:\/\//.test(manifest?.install ?? '');
}

/** The engine statuses a "Solve now" button is offered for. */
export const SOLVABLE: ReadonlySet<EngineRecord['status']> = new Set([
  'denied',
  'degraded',
  'error',
  'missing',
]);

const PROBLEM: Record<EngineRecord['status'], string> = {
  active: 'works',
  degraded: 'only partly works',
  denied: 'is installed, but the SSH user GRIDCITY connects as may not use it',
  error: 'is installed, but its check failed',
  missing: 'is not installed',
};

/** One line for the agent panel: what is being solved. */
export function solveTitle(server: ServerEngines, engine: EngineRecord, name: string): string {
  return engine.status === 'missing'
    ? `Install ${name} on ${server.hostName}`
    : `${name} on ${server.hostName}: ${PROBLEM[engine.status]}`;
}

/**
 * The request handed to an AI agent: the facts GRIDCITY has, the goal, and
 * the rules (look first, explain before changing, smallest change, verify).
 * Every command still goes through an approval card.
 */
export function solveRequest(
  server: ServerEngines,
  engine: EngineRecord,
  manifest: EngineManifest | undefined,
): string {
  const name = manifest?.name ?? engine.engineId;
  const lines = [
    `GRIDCITY's engine check: on server "${server.hostName}" (id ${server.hostId}), ${name} ${PROBLEM[engine.status]}.`,
  ];
  if (engine.note) lines.push(`GRIDCITY's note: ${engine.note}`);
  if (engine.version) lines.push(`Version found: ${engine.version}.`);
  if (manifest) {
    lines.push(
      `Goal: ${name} usable by the SSH user GRIDCITY connects as, with these capabilities: ${manifest.capabilities.join(', ')}.`,
      `What that user needs: ${manifest.permissions}`,
    );
    if (engine.status === 'missing') lines.push(`How to install it: ${manifest.install}`);
  }
  lines.push(
    'Please:',
    '1. Find the cause with read-only commands first.',
    '2. Tell me the smallest change that fixes it and why, before running anything that changes the server.',
    engine.status === 'missing'
      ? '3. Install it from the official package source for this OS only; no curl-to-shell scripts from elsewhere.'
      : '3. Do not widen access beyond what this needs (for example, no passwordless sudo for every command).',
    `4. Afterwards, check that ${name} works as that SSH user, and tell me to press "Check now" in the Engines panel.`,
  );
  return lines.join('\n');
}
