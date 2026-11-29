import type { ContainerActionResult, Host } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { ApprovalGate } from './approvals';
import { FleetTools, type FleetAccess } from './fleet-tools';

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

function setup(verified = true) {
  const gate = new ApprovalGate();
  const audit: string[] = [];
  const performed: string[] = [];
  const fleet: FleetAccess = {
    hosts: () => [host],
    states: () => [],
    isConnected: () => true,
    exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
    resources: () => [],
    resourceStates: () => [],
    demoMode: () => false,
    containers: () => ({
      docker: 'ok',
      kubernetes: 'missing',
      containers: [
        {
          name: 'api',
          image: 'shop/api:1.4',
          state: 'running',
          restarts: 0,
          exitCode: 0,
          oomKilled: false,
          health: null,
          restartPolicy: 'always',
          startedAt: null,
          cpuPercent: 1.5,
          memory: '80MiB / 1GiB',
          imageId: 'sha256:abc',
        },
      ],
      pods: { total: 0, problems: [] },
      at: 0,
    }),
    containerAction: async (hostId, container, action, by): Promise<ContainerActionResult> => {
      performed.push(`${hostId} ${container} ${action} ${by}`);
      return {
        hostId,
        container,
        action,
        accepted: true,
        error: null,
        verification: verified
          ? { verified: true, state: 'running', health: null, detail: 'Seen running.' }
          : { verified: false, state: 'restarting', health: null, detail: 'Did not stay up.' },
        durationMs: 4200,
        engine: 'docker',
      };
    },
  };
  const tools = new FleetTools({
    fleet,
    gate,
    audit: {
      append: (kind: string, _h: string | null, d: string | null) =>
        void audit.push(`${kind} ${d}`),
    } as never,
    waitMs: 1000,
  });
  return { gate, tools, audit, performed };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('container tools for AI agents', () => {
  it('lists containers with the actions their state allows', () => {
    const { tools } = setup();
    expect(tools.listContainers('web-1')).toMatchObject({
      servers: [
        {
          name: 'web-1',
          engine: 'ok',
          containers: [{ name: 'api', actions: ['restart', 'stop', 'pause'] }],
        },
      ],
    });
  });

  it('waits for the user, marks a restart as risky, then reports VERIFIED', async () => {
    const { gate, tools, performed } = setup();
    const pending = tools.containerAction({
      server: 'web-1',
      container: 'api',
      action: 'restart',
      client: 'Claude Code',
    });
    await until(() => gate.approvals.length > 0);
    const card = gate.approvals[0]!;
    expect(card.command).toBe('docker restart api');
    expect(card.risk).toMatch(/restarts a running container/);
    expect(performed).toHaveLength(0); // nothing ran before the click
    gate.decide(card.id, 'allow');
    const result = await pending;
    expect(result).toMatchObject({ state: 'done', exitCode: 0 });
    expect(result.state === 'done' && result.stdout).toMatch(/VERIFIED/);
    expect(performed[0]).toBe('web api restart Claude Code, allowed by you');
  });

  it('never claims success it did not see', async () => {
    const { gate, tools } = setup(false);
    const pending = tools.containerAction({
      server: 'web',
      container: 'api',
      action: 'start',
      client: 'Cursor',
    });
    await until(() => gate.approvals.length > 0);
    expect(gate.approvals[0]!.risk).toBeNull(); // starting interrupts nothing
    gate.decide(gate.approvals[0]!.id, 'allow');
    const result = await pending;
    expect(result).toMatchObject({ state: 'done', exitCode: 1 });
    expect(result.state === 'done' && result.stdout).toMatch(/NOT VERIFIED/);
  });

  it('does nothing when denied and audits the refusal', async () => {
    const { gate, tools, performed, audit } = setup();
    const pending = tools.containerAction({
      server: 'web',
      container: 'api',
      action: 'stop',
      client: 'Cursor',
    });
    await until(() => gate.approvals.length > 0);
    gate.decide(gate.approvals[0]!.id, 'deny', { note: 'not during business hours' });
    const result = await pending;
    expect(result).toMatchObject({ state: 'refused' });
    expect(performed).toHaveLength(0);
    expect(audit[0]).toMatch(/^agent_command_denied Cursor \(denied\): docker stop api/);
  });

  it('refuses unknown actions and unsafe names without asking', async () => {
    const { gate, tools } = setup();
    await expect(
      tools.containerAction({ server: 'web', container: 'api', action: 'rm', client: 'x' }),
    ).resolves.toMatchObject({ state: 'refused' });
    await expect(
      tools.containerAction({ server: 'web', container: 'a;reboot', action: 'stop', client: 'x' }),
    ).resolves.toMatchObject({ state: 'refused' });
    expect(gate.approvals).toHaveLength(0);
  });
});
