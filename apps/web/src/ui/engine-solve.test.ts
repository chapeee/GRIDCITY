import type { EngineManifest, EngineRecord, ServerEngines } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { canSolve, SOLVABLE, solveRequest, solveTitle } from './engine-solve';

const server = { hostId: 'web-1', hostName: 'web-1' } as ServerEngines;
const manifest = {
  id: 'docker',
  name: 'Docker',
  capabilities: ['container.read', 'container.write'],
  permissions: 'membership of the "docker" group, or sudo for docker',
  install: 'https://docs.docker.com/engine/install/',
} as EngineManifest;
const engine = (status: EngineRecord['status'], note: string | null = null) =>
  ({
    engineId: 'docker',
    status,
    version: '26.1.5',
    capabilities: [],
    note,
    lastSuccessAt: null,
  }) as unknown as EngineRecord;

describe('engine solve requests', () => {
  it('offers Solve now only for engines with a problem', () => {
    expect(SOLVABLE.has('active')).toBe(false);
    for (const status of ['denied', 'degraded', 'error', 'missing'] as const) {
      expect(SOLVABLE.has(status)).toBe(true);
    }
  });

  it('offers no install for engines that come with the OS', () => {
    expect(canSolve(engine('missing'), manifest)).toBe(true);
    expect(canSolve(engine('missing'), { ...manifest, install: 'part of systemd' })).toBe(false);
    expect(canSolve(engine('denied'), { ...manifest, install: 'part of systemd' })).toBe(true);
    expect(canSolve(engine('active'), manifest)).toBe(false);
  });

  it('gives the agent the facts, the goal and the rules', () => {
    const text = solveRequest(server, engine('denied', 'add it to the "docker" group'), manifest);
    expect(text).toContain('server "web-1" (id web-1)');
    expect(text).toContain('Docker is installed, but the SSH user GRIDCITY connects as may not');
    expect(text).toContain('add it to the "docker" group');
    expect(text).toContain('container.read, container.write');
    expect(text).toContain('read-only commands first');
    expect(text).toContain('no passwordless sudo for every command');
    expect(text).not.toContain('How to install it');
  });

  it('asks for an install from the official source when the engine is missing', () => {
    const text = solveRequest(server, engine('missing'), manifest);
    expect(text).toContain('How to install it: https://docs.docker.com/engine/install/');
    expect(text).toContain('official package source');
    expect(solveTitle(server, engine('missing'), 'Docker')).toBe('Install Docker on web-1');
    expect(solveTitle(server, engine('degraded'), 'Docker')).toBe(
      'Docker on web-1: only partly works',
    );
  });
});
