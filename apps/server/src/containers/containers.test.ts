import { describe, expect, it } from 'vitest';
import { actionsFor, expectedState, isContainerRef } from '@app/shared';
import { ContainerError } from './adapter';
import { DockerCliAdapter, parseInspect, redactArgument, type ContainerRunner } from './docker-cli';
import { ContainerService } from './service';

/** A fake server: answers engine detection, inspect and actions from a script of states. */
function fakeServer(options: {
  engine?: string;
  states: string[];
  actionExit?: number;
  actionError?: string;
}) {
  const commands: string[] = [];
  let index = 0;
  const runner: ContainerRunner = {
    async exec(command) {
      commands.push(command);
      if (command === 'sh -s')
        return { stdout: `engine ${options.engine ?? 'docker'}\n`, stderr: '', exitCode: 0 };
      if (command.includes('inspect --format')) {
        const state = options.states[Math.min(index++, options.states.length - 1)]!;
        if (state === 'gone')
          return { stdout: '', stderr: 'Error: No such object: web', exitCode: 1 };
        return { stdout: `${state}\n`, stderr: '', exitCode: 0 };
      }
      if (/ (start|stop|restart|pause|unpause) '/.test(command)) {
        return {
          stdout: '',
          stderr: options.actionError ?? '',
          exitCode: options.actionExit ?? 0,
        };
      }
      return { stdout: '', stderr: 'unexpected', exitCode: 1 };
    },
  };
  let clock = 0;
  const adapter = new DockerCliAdapter({
    runner,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    verifyMs: 10_000,
    healthVerifyMs: 30_000,
    settleMs: 3000,
  });
  return { adapter, commands, runner };
}

describe('container model', () => {
  it('accepts plain names and ids only', () => {
    expect(isContainerRef('web')).toBe(true);
    expect(isContainerRef('shop_api.1')).toBe(true);
    expect(isContainerRef('3f2a9c1b0d4e')).toBe(true);
    for (const bad of ["web'; rm -rf /", 'a b', '$(id)', '-rf', '', 'x`y`']) {
      expect(isContainerRef(bad)).toBe(false);
    }
  });

  it('knows what each state allows and what proves an action', () => {
    expect(actionsFor('running')).toEqual(['restart', 'stop', 'pause']);
    expect(actionsFor('exited')).toEqual(['start']);
    expect(actionsFor('paused')).toEqual(['unpause', 'stop']);
    expect(expectedState('stop')).toBe('exited');
    expect(expectedState('restart')).toBe('running');
  });
});

describe('DockerCliAdapter.perform', () => {
  it('verifies a restart only when a new run started and stayed up', async () => {
    const { adapter, commands } = fakeServer({
      states: ['running||T1', 'running||T1', 'running||T2', 'running||T2'],
    });
    const result = await adapter.perform('web', 'restart');
    expect(result.accepted).toBe(true);
    expect(result.verification.verified).toBe(true);
    expect(result.verification.state).toBe('running');
    expect(commands).toContain("docker restart 'web'");
  });

  it('does not verify a container that crashes right after starting', async () => {
    const { adapter } = fakeServer({
      states: ['exited||T1', 'running||T2', 'restarting||T2', 'restarting||T2'],
    });
    const result = await adapter.perform('web', 'start');
    expect(result.accepted).toBe(true);
    expect(result.verification.verified).toBe(false);
    expect(result.verification.detail).toMatch(/did not stay/);
  });

  it('waits for a health check and refuses to call unhealthy a success', async () => {
    const { adapter } = fakeServer({
      states: ['exited||T1', 'running|starting|T2', 'running|starting|T2', 'running|unhealthy|T2'],
    });
    const result = await adapter.perform('web', 'start');
    expect(result.verification.verified).toBe(false);
    expect(result.verification.health).toBe('unhealthy');
  });

  it('verifies a healthy start', async () => {
    const { adapter } = fakeServer({
      states: ['exited||T1', 'running|starting|T2', 'running|healthy|T2', 'running|healthy|T2'],
    });
    const result = await adapter.perform('web', 'start');
    expect(result.verification).toMatchObject({ verified: true, health: 'healthy' });
  });

  it('ignores a stale health status after a stop', async () => {
    const { adapter } = fakeServer({ states: ['running|healthy|T1', 'exited|unhealthy|T1'] });
    const result = await adapter.perform('web', 'stop');
    expect(result.verification).toMatchObject({ verified: true, state: 'exited', health: null });
  });

  it('gives up after the deadline without claiming success', async () => {
    const { adapter } = fakeServer({ states: ['running||T1', 'running||T1'] });
    const result = await adapter.perform('web', 'stop');
    expect(result.verification.verified).toBe(false);
    expect(result.verification.detail).toMatch(/still running/);
  });

  it('reports the engine refusing the action', async () => {
    const { adapter } = fakeServer({
      states: ['exited||T1'],
      actionExit: 1,
      actionError: 'Error response from daemon: container web is not running',
    });
    const result = await adapter.perform('web', 'pause');
    expect(result.accepted).toBe(false);
    expect(result.error).toMatch(/not running/);
    expect(result.verification.verified).toBe(false);
  });

  it('refuses unsafe references before running anything', async () => {
    const { adapter, commands } = fakeServer({ states: ['running||T1'] });
    await expect(adapter.perform("web';reboot;'", 'stop')).rejects.toMatchObject({ status: 400 });
    expect(commands).toHaveLength(0);
  });

  it('explains a docker the SSH user may not use', async () => {
    const { adapter } = fakeServer({ engine: 'denied', states: [] });
    await expect(adapter.perform('web', 'stop')).rejects.toThrow(/docker" group/);
  });

  it('uses sudo -n or podman when that is what works', async () => {
    const sudo = fakeServer({ engine: 'sudo -n docker', states: ['running||T1', 'exited||T1'] });
    const result = await sudo.adapter.perform('web', 'stop');
    expect(sudo.commands).toContain("sudo -n docker stop 'web'");
    expect(result.engine).toBe('docker');
    const podman = fakeServer({ engine: 'podman', states: ['running||T1', 'exited||T1'] });
    expect((await podman.adapter.perform('web', 'stop')).engine).toBe('podman');
  });
});

describe('parseInspect', () => {
  const raw = JSON.stringify([
    {
      Id: 'abcdef1234567890',
      Name: '/shop-api-1',
      Created: '2026-11-20T10:00:00Z',
      Path: 'node',
      Args: ['server.js', '--db-password=hunter2', '--port=3000'],
      Image: 'sha256:111',
      RestartCount: 2,
      State: {
        Status: 'running',
        ExitCode: 0,
        StartedAt: '2026-11-28T10:00:00Z',
        FinishedAt: '0001-01-01T00:00:00Z',
        Health: {
          Status: 'healthy',
          Log: [{ Start: '2026-11-28T10:01:00Z', ExitCode: 0, Output: 'ok\n' }],
        },
      },
      Config: {
        Image: 'shop/api:1.4',
        Env: ['DATABASE_URL=postgres://u:secret@db/shop', 'PORT=3000'],
        Labels: {
          'com.docker.compose.project': 'shop',
          'com.docker.compose.service': 'api',
          'traefik.http.middlewares.auth.basicauth.users': 'admin:$apr1$hash',
        },
      },
      HostConfig: { RestartPolicy: { Name: 'unless-stopped' } },
      Mounts: [
        { Type: 'volume', Source: '/var/lib/docker/volumes/data', Destination: '/data', RW: true },
      ],
      NetworkSettings: {
        Ports: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '3000' }], '9229/tcp': null },
        Networks: { shop_default: {} },
      },
    },
  ]);

  it('keeps what an operator needs and drops secrets', () => {
    const details = parseInspect(raw, 'docker')!;
    expect(details).toMatchObject({
      id: 'abcdef123456',
      name: 'shop-api-1',
      image: 'shop/api:1.4',
      state: 'running',
      health: 'healthy',
      finishedAt: null,
      restartPolicy: 'unless-stopped',
      compose: { project: 'shop', service: 'api' },
      networks: ['shop_default'],
      envNames: ['DATABASE_URL', 'PORT'],
    });
    expect(details.ports).toEqual([
      { container: '3000/tcp', host: '127.0.0.1:3000' },
      { container: '9229/tcp', host: null },
    ]);
    const text = JSON.stringify(details);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('postgres://');
    expect(text).not.toContain('$apr1$');
    expect(details.command).toContain('--port=3000');
  });

  it('redacts credential-looking arguments only', () => {
    expect(redactArgument('--api-token=abc')).toBe('--api-token=•••');
    expect(redactArgument('--port=80')).toBe('--port=80');
  });

  it('returns null for something that is not inspect output', () => {
    expect(parseInspect('not json', 'docker')).toBeNull();
    expect(parseInspect('[]', 'docker')).toBeNull();
  });
});

describe('ContainerService', () => {
  it('audits every action with who asked and the verified outcome', async () => {
    const { runner } = fakeServer({ states: ['running||T1', 'exited||T1', 'exited||T1'] });
    const audit: string[] = [];
    const changed: string[] = [];
    let clock = 0;
    const service = new ContainerService({
      runnerFor: () => runner,
      hostName: () => 'web-1',
      audit: { append: (kind, host, detail) => void audit.push(`${kind} ${host} ${detail}`) },
      onChanged: (hostId) => void changed.push(hostId),
      createAdapter: (r) =>
        new DockerCliAdapter({
          runner: r,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
        }),
    });
    const result = await service.perform('web', 'api', 'stop', 'you');
    expect(result.hostId).toBe('web');
    expect(audit[0]).toMatch(/^container_action web stop api \(docker\) by you: verified exited/);
    expect(changed).toEqual(['web']);
  });

  it('refuses a second action on the same container while one runs', async () => {
    let release: () => void = () => undefined;
    const service = new ContainerService({
      runnerFor: () => ({ exec: async () => ({ stdout: '', stderr: '', exitCode: 0 }) }),
      hostName: () => 'web-1',
      createAdapter: () => ({
        engine: async () => 'docker',
        inspect: async () => {
          throw new Error('unused');
        },
        logs: async () => {
          throw new Error('unused');
        },
        perform: (container, action) =>
          new Promise((resolve) => {
            release = () =>
              resolve({
                hostId: '',
                container,
                action,
                accepted: true,
                error: null,
                verification: { verified: true, state: 'running', health: null, detail: 'ok' },
                durationMs: 1,
                engine: 'docker',
              });
          }),
      }),
    });
    const first = service.perform('web', 'api', 'restart', 'you');
    await expect(service.perform('web', 'api', 'stop', 'you')).rejects.toBeInstanceOf(
      ContainerError,
    );
    release();
    await expect(first).resolves.toMatchObject({ accepted: true });
  });

  it('says when the server is not connected', async () => {
    const service = new ContainerService({ runnerFor: () => undefined, hostName: () => 'web-1' });
    await expect(service.inspect('web', 'api')).rejects.toMatchObject({ status: 409 });
  });
});
