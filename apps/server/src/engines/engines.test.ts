import { hasCapability, type Host } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { parseProbe } from './probe';
import { EngineRegistry, type EngineStateStore } from './registry';

const host: Host = {
  id: 'web',
  name: 'web-1',
  address: '10.0.0.5',
  port: 22,
  user: 'ops',
  district: 'Prod',
  tags: [],
  auth: { method: 'agent' },
};

const FULL = [
  '@@engine docker active 27.3.1',
  '@@cap docker container.read container.logs container.write',
  '@@engine podman missing -',
  '@@engine kubernetes degraded -',
  "@@note kubernetes kubectl is installed but cannot reach a cluster with this user's kubeconfig",
  '@@engine trivy active 0.57.1',
  '@@cap trivy image.scan',
  '@@engine crowdsec denied -',
  '@@note crowdsec cscli needs root: allow sudo for cscli without a password',
  '@@engine fail2ban active 1.0.2',
  '@@cap fail2ban security.bans.read',
  '@@sudo fail2ban',
  '@@engine systemd active 252',
  '@@cap systemd services.read',
  '@@engine journald denied 252',
  '@@engine restic missing -',
  '@@engine madeup active 1',
  '@@cap docker root.everything',
  '@@end',
].join('\n');

describe('parseProbe', () => {
  it('reads engines, capabilities, notes and sudo use', () => {
    const result = parseProbe(FULL)!;
    const docker = result.engines.find((e) => e.engineId === 'docker')!;
    expect(docker).toMatchObject({ status: 'active', version: '27.3.1' });
    // a capability an engine cannot provide is never accepted
    expect(docker.capabilities).toEqual(['container.read', 'container.logs', 'container.write']);
    expect(result.engines.find((e) => e.engineId === 'kubernetes')?.note).toMatch(/cannot reach/);
    expect(result.engines.some((e) => e.engineId === 'madeup')).toBe(false);
    expect(result.viaSudo).toEqual(['fail2ban']);
  });

  it('marks Trivy degraded without a container engine to read images', () => {
    const result = parseProbe(
      [
        '@@engine docker missing -',
        '@@engine trivy active 0.57.1',
        '@@cap trivy image.scan',
        '@@end',
      ].join('\n'),
    )!;
    expect(result.engines.find((e) => e.engineId === 'trivy')).toMatchObject({
      status: 'degraded',
      capabilities: [],
    });
  });

  it('refuses output that did not finish', () => {
    expect(parseProbe('@@engine docker active 27')).toBeNull();
  });
});

function memoryStore(): EngineStateStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    getJson: <T>(key: string) => (data.get(key) as T) ?? null,
    setJson: (key, value) => void data.set(key, JSON.parse(JSON.stringify(value))),
  };
}

describe('EngineRegistry', () => {
  const output = (docker: 'active' | 'missing') =>
    [
      `@@engine docker ${docker} ${docker === 'active' ? '27.3.1' : '-'}`,
      ...(docker === 'active'
        ? ['@@cap docker container.read container.logs container.write']
        : []),
      '@@end',
    ].join('\n');

  it('discovers capabilities, fills the catalogue, and keeps the last success', async () => {
    let clock = 1000;
    let answer = output('active');
    const store = memoryStore();
    const audit: string[] = [];
    const registry = new EngineRegistry({
      hosts: () => [host],
      runnerFor: () => ({ exec: async () => ({ stdout: answer }) }),
      store,
      audit: { append: (kind, _h, detail) => void audit.push(`${kind} ${detail}`) },
      now: () => clock,
    });
    await registry.probeAll();
    expect(registry.has('web', 'container.write')).toBe(true);
    expect(registry.has('web', 'image.scan')).toBe(false);
    const view = registry.view()[0]!;
    expect(view.engines.map((e) => e.engineId)).toContain('restic'); // every manifest is listed
    expect(view.engines.find((e) => e.engineId === 'docker')?.lastSuccessAt).toBe(1000);
    expect(audit).toHaveLength(0); // the first look is a baseline, not a change

    clock = 2000;
    answer = output('missing');
    await registry.probeAll();
    expect(registry.has('web', 'container.read')).toBe(false);
    expect(
      registry.server('web')?.engines.find((e) => e.engineId === 'docker')?.lastSuccessAt,
    ).toBe(1000);
    expect(audit).toEqual(['engine_changed Docker: active → missing']);

    // A new process reads the saved state.
    const again = new EngineRegistry({ hosts: () => [host], runnerFor: () => undefined, store });
    expect(again.server('web')?.checkedAt).toBe(2000);
  });

  it('opens the circuit after repeated failures and keeps the last known engines', async () => {
    let clock = 0;
    let calls = 0;
    let fail = false;
    const registry = new EngineRegistry({
      hosts: () => [host],
      runnerFor: () => ({
        exec: async () => {
          calls++;
          if (fail) throw new Error('channel closed');
          return { stdout: output('active') };
        },
      }),
      now: () => clock,
      failureThreshold: 2,
      pauseMs: 60_000,
    });
    await registry.probeAll();
    fail = true;
    await registry.probeAll();
    await registry.probeAll();
    const paused = registry.server('web')!;
    expect(paused.probeError).toMatch(/channel closed/);
    expect(paused.pausedUntil).toBe(60_000);
    expect(hasCapability(paused, 'container.read')).toBe(true); // last known, still shown
    const before = calls;
    await registry.probeAll(); // paused: not even tried
    expect(calls).toBe(before);
    await registry.probeAll(true); // "check now" still tries
    expect(calls).toBe(before + 1);
    clock = 61_000;
    fail = false;
    await registry.probeAll(); // half-open: tries again and closes on success
    expect(registry.server('web')).toMatchObject({ probeError: null, pausedUntil: null });
  });

  it('lists servers it could not reach yet', () => {
    const registry = new EngineRegistry({ hosts: () => [host], runnerFor: () => undefined });
    expect(registry.view()).toEqual([
      expect.objectContaining({ hostId: 'web', checkedAt: null, engines: [] }),
    ]);
  });
});
