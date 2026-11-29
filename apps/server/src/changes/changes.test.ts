import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createUnknownHostState, type HostState } from '@app/shared';
import { openDatabase, type AppDatabase } from '../storage/database';
import type { ContainerInfo, ContainerSnapshot } from '../insights/containers';
import { buildIncidentTimeline } from '../insights/incident';
import {
  bootTime,
  diffBoot,
  diffContainers,
  diffPackages,
  diffPorts,
  portBaseline,
  PACKAGE_SUMMARY_OVER,
} from './diff';
import { auditedChanges, ChangeStore, ChangeTracker, mergeChanges } from './tracker';

const container = (name: string, image: string, imageId: string | null): ContainerInfo => ({
  name,
  image,
  imageId,
  state: 'running',
  restarts: 0,
  exitCode: 0,
  oomKilled: false,
  health: null,
  restartPolicy: 'no',
  startedAt: null,
  cpuPercent: null,
  memory: null,
});

const snapshot = (containers: ContainerInfo[], docker: 'ok' | 'denied' = 'ok') => ({
  docker,
  kubernetes: 'missing' as const,
  containers,
  pods: { total: 0, problems: [] },
});

describe('diffs', () => {
  it('tells a deploy from an added or removed container', () => {
    const changes = diffContainers(
      {
        web: { image: 'app:1', imageId: 'sha256:111111111111aaaa' },
        old: { image: 'redis:7', imageId: 'sha256:222222222222' },
        same: { image: 'db:16', imageId: 'sha256:333' },
      },
      {
        web: { image: 'app:1', imageId: 'sha256:999999999999bbbb' },
        same: { image: 'db:16', imageId: 'sha256:333' },
        worker: { image: 'app:1', imageId: null },
      },
      5,
    );
    expect(changes.map((c) => [c.kind, c.subject])).toEqual([
      ['container-deployed', 'web'],
      ['container-added', 'worker'],
      ['container-removed', 'old'],
    ]);
    expect(changes[0]).toMatchObject({ from: 'app:1 (111111111111)', to: 'app:1 (999999999999)' });
  });

  it('tracks ports reachable from outside only', () => {
    const before = portBaseline([
      { port: 22, protocol: 'tcp', address: '0.0.0.0', process: 'sshd' },
      { port: 5432, protocol: 'tcp', address: '127.0.0.1', process: 'postgres' },
    ]);
    expect(before).toEqual({ 'tcp/22': '0.0.0.0 sshd' });
    const after = portBaseline([
      { port: 22, protocol: 'tcp', address: '::', process: null },
      { port: 8080, protocol: 'tcp', address: '0.0.0.0', process: 'node' },
    ]);
    expect(diffPorts(before, after, 1).map((c) => `${c.kind} ${c.subject}`)).toEqual([
      'port-opened tcp/8080',
    ]);
    expect(diffPorts(after, before, 1).map((c) => `${c.kind} ${c.subject}`)).toEqual([
      'port-closed tcp/8080',
    ]);
  });

  it('sees a reboot, not poll jitter', () => {
    const boot = bootTime(1_000_000_000, 3600)!;
    expect(boot).toBe(1_000_000_000 - 3_600_000);
    expect(diffBoot(boot, boot + 30_000)).toEqual([]);
    expect(diffBoot(null, boot)).toEqual([]);
    const [reboot] = diffBoot(boot, boot + 3_600_000);
    expect(reboot).toMatchObject({ kind: 'reboot', at: boot + 3_600_000 });
  });

  it('lists package changes, and summarises a large upgrade', () => {
    const small = diffPackages({ a: '1', b: '1', c: '1' }, { a: '2', b: '1', d: '1' }, 1);
    expect(small.map((c) => `${c.kind} ${c.subject}`)).toEqual([
      'package-installed d',
      'package-removed c',
      'package-upgraded a',
    ]);
    const before = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, '1.0']));
    const after = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}`, '1.1']));
    const big = diffPackages(before, after, 1);
    expect(big).toHaveLength(1);
    expect(big[0]).toMatchObject({ kind: 'package-upgraded', subject: '40 packages' });
    expect(PACKAGE_SUMMARY_OVER).toBeLessThan(40);
  });
});

describe('ChangeTracker', () => {
  let db: AppDatabase;
  let kv: Map<string, unknown>;
  let store: ChangeStore;
  let containers: (ContainerSnapshot & { at: number }) | null;
  let states: HostState[];
  let tracker: ChangeTracker;
  let now: number;

  beforeEach(() => {
    db = openDatabase(':memory:');
    kv = new Map();
    store = new ChangeStore(db);
    containers = null;
    states = [];
    now = 1_000_000;
    tracker = new ChangeTracker({
      hostIds: () => ['h1'],
      containers: () => containers,
      states: () => states,
      baselines: {
        getJson: <T>(key: string) => (kv.get(key) as T) ?? null,
        setJson: (key, value) => void kv.set(key, value),
      },
      store,
      now: () => now,
    });
  });
  afterEach(() => db.close());

  it('only sets a baseline the first time, then stores differences', () => {
    containers = { ...snapshot([container('web', 'app:1', 'sha256:aaa')]), at: 1 };
    tracker.check();
    expect(store.between(0, Infinity, null)).toEqual([]);
    expect(tracker.trackingSince()).toEqual({ h1: 1_000_000 });

    now += 60_000;
    containers = { ...snapshot([container('web', 'app:1', 'sha256:bbb')]), at: 2 };
    tracker.check();
    // The same snapshot read again adds nothing.
    tracker.check();
    const changes = store.between(0, Infinity, 'h1');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'container-deployed',
      hostId: 'h1',
      source: 'observed',
    });
  });

  it('does not read "Docker unreachable" or an empty port list as everything removed', () => {
    containers = { ...snapshot([container('web', 'app:1', 'sha256:aaa')]), at: 1 };
    tracker.check();
    containers = { ...snapshot([], 'denied'), at: 2 };
    tracker.check();
    const base = {
      ...createUnknownHostState('h1'),
      status: 'online' as const,
      lastSeenAt: now,
      uptimeSeconds: 100,
    };
    states = [
      {
        ...base,
        services: {
          listening: [{ port: 22, protocol: 'tcp', address: '0.0.0.0', process: null }],
        } as never,
      },
    ];
    tracker.check();
    states = [{ ...base, services: { listening: [] } as never }];
    tracker.check();
    expect(store.between(0, Infinity, null)).toEqual([]);
  });

  it('records a reboot from the uptime', () => {
    const state = (uptimeSeconds: number) => ({
      ...createUnknownHostState('h1'),
      status: 'online' as const,
      lastSeenAt: now,
      uptimeSeconds,
    });
    states = [state(86_400)];
    tracker.check();
    now += 600_000;
    states = [state(30)];
    tracker.check();
    const [reboot] = store.between(0, Infinity, null);
    expect(reboot).toMatchObject({ kind: 'reboot', at: now - 30_000 });
    // Next poll: same boot, no second reboot.
    now += 60_000;
    states = [state(90)];
    tracker.check();
    expect(store.between(0, Infinity, null)).toHaveLength(1);
  });

  it('merges audited actions and shows changes in the incident timeline', () => {
    tracker.observePackages('h1', [{ name: 'openssl', version: '3.0.1' }], now);
    now += 1000;
    tracker.observePackages('h1', [{ name: 'openssl', version: '3.0.2' }], now);
    const observed = store.between(0, Infinity, 'h1');
    const audited = auditedChanges([
      { id: 1, at: now + 5, kind: 'container_action', hostId: 'h1', detail: 'restart web' },
      { id: 2, at: now + 6, kind: 'settings_changed', hostId: null, detail: 'x' },
      { id: 3, at: now + 7, kind: 'connection_opened', hostId: 'h1', detail: null },
    ]);
    const merged = mergeChanges(observed, audited, 10);
    expect(merged.map((c) => `${c.source} ${c.kind}`)).toEqual([
      'gridcity action',
      'observed package-upgraded',
    ]);
    const timeline = buildIncidentTimeline({
      since: 0,
      until: now + 10,
      targetId: 'h1',
      statuses: [],
      findings: [],
      audit: [],
      changes: observed,
    });
    expect(timeline).toEqual([
      expect.objectContaining({
        kind: 'change',
        title: 'package changed',
        detail: 'openssl 3.0.1 → 3.0.2',
      }),
    ]);
  });
});
