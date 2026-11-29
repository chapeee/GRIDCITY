import { describe, expect, it } from 'vitest';
import type { ImageScan } from '@app/shared';
import { isImageRef, parseTrivyReport, trivyCommand } from './trivy';
import { createImageScanProducer, imagesInUse } from './image-scan-producer';
import type { ContainerInfo, ContainerSnapshot } from '../insights/containers';

const base = {
  hostId: 'h1',
  imageId: 'sha256:aaaaaaaaaaaaaaaa',
  image: 'nginx:alpine',
  scannedAt: 1000,
  engineVersion: '0.57.1',
};

const report = (vulns: Record<string, unknown>[]) =>
  JSON.stringify({
    Metadata: { OS: { Family: 'alpine', Name: '3.20.3' } },
    Results: [
      { Target: 'nginx:alpine (alpine 3.20.3)', Vulnerabilities: vulns },
      { Target: 'usr/bin/thing', Vulnerabilities: null },
    ],
  });

describe('trivy', () => {
  it('accepts image refs and rejects shell syntax', () => {
    expect(isImageRef('nginx:alpine')).toBe(true);
    expect(isImageRef('ghcr.io/org/app@sha256:abc')).toBe(true);
    expect(isImageRef("nginx'; rm x")).toBe(false);
    expect(isImageRef('a/../b')).toBe(false);
    expect(isImageRef('$(id)')).toBe(false);
    expect(() => trivyCommand('x;y', 'docker', false)).toThrow();
  });

  it('builds a low-priority, local-only scan command', () => {
    const cmd = trivyCommand('nginx:alpine', 'podman', true);
    expect(cmd).toMatch(/^sudo -n nice -n 19 trivy image /);
    expect(cmd).toContain("--image-src podman 'nginx:alpine'");
    expect(cmd).toContain('--scanners vuln');
  });

  it('counts every finding and keeps the worst first', () => {
    const scan = parseTrivyReport(
      'some warning line\n' +
        report([
          { VulnerabilityID: 'CVE-1', PkgName: 'a', Severity: 'LOW', InstalledVersion: '1' },
          {
            VulnerabilityID: 'CVE-2',
            PkgName: 'b',
            Severity: 'CRITICAL',
            FixedVersion: '2',
            PrimaryURL: 'https://avd.aquasec.com/nvd/cve-2',
          },
          { VulnerabilityID: 'CVE-3', PkgName: 'c', Severity: 'HIGH', PrimaryURL: 'javascript:x' },
          { VulnerabilityID: 'CVE-4', PkgName: 'd', Severity: 'WEIRD' },
        ]),
      base,
    );
    expect(scan.error).toBeNull();
    expect(scan.os).toBe('alpine 3.20.3');
    expect(scan.counts).toEqual({ CRITICAL: 1, HIGH: 1, MEDIUM: 0, LOW: 1, UNKNOWN: 1 });
    expect(scan.fixable).toBe(1);
    expect(scan.vulnerabilities.map((v) => v.id)).toEqual(['CVE-2', 'CVE-3', 'CVE-1', 'CVE-4']);
    expect(scan.vulnerabilities[0]!.url).toBe('https://avd.aquasec.com/nvd/cve-2');
    expect(scan.vulnerabilities[1]!.url).toBeNull();
  });

  it('caps the kept list but not the counts', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({
      VulnerabilityID: `CVE-${i}`,
      PkgName: 'p',
      Severity: 'MEDIUM',
    }));
    const scan = parseTrivyReport(report(many), base);
    expect(scan.counts.MEDIUM).toBe(200);
    expect(scan.vulnerabilities).toHaveLength(150);
    expect(scan.truncated).toBe(true);
  });

  it('reports a failed scan instead of an empty clean one', () => {
    const scan = parseTrivyReport(
      '2026-11-29T10:00:00Z\tFATAL\tunable to find the specified image "x"',
      base,
    );
    expect(scan.error).toContain('unable to find the specified image');
    expect(parseTrivyReport('', base).error).toBe('no output');
    expect(parseTrivyReport('{not json', base).error).toMatch(/not a report/);
  });
});

const container = (over: Partial<ContainerInfo>): ContainerInfo => ({
  name: 'web',
  image: 'nginx:alpine',
  state: 'running',
  restarts: 0,
  exitCode: 0,
  oomKilled: false,
  health: null,
  restartPolicy: 'no',
  startedAt: null,
  cpuPercent: null,
  memory: null,
  imageId: 'sha256:aaaaaaaaaaaaaaaa',
  ...over,
});

const snapshotOf = (containers: ContainerInfo[]): ContainerSnapshot => ({
  docker: 'ok',
  kubernetes: 'missing',
  containers,
  pods: { total: 0, problems: [] },
});

function harness(options: { canScan?: boolean; enabled?: boolean; output?: string } = {}) {
  const store = new Map<string, unknown>();
  const commands: string[] = [];
  let snapshot = snapshotOf([
    container({}),
    container({ name: 'web2' }),
    container({ name: 'db', image: 'postgres:16', imageId: 'sha256:bbbbbbbbbbbbbbbb' }),
    container({ name: 'old', state: 'exited', imageId: 'sha256:cccccccccccccccc' }),
  ]);
  const producer = createImageScanProducer({
    hosts: () => [{ id: 'h1', name: 'web-1' } as never],
    runnerFor: () => ({
      exec: async (command) => {
        commands.push(command);
        return {
          stdout:
            options.output ??
            report([
              {
                VulnerabilityID: 'CVE-9',
                PkgName: 'openssl',
                Severity: 'CRITICAL',
                FixedVersion: '3.1',
              },
            ]),
        };
      },
    }),
    snapshot: () => snapshot,
    canScan: () => options.canScan ?? true,
    viaSudo: () => false,
    imageSource: () => 'docker',
    trivyVersion: () => '0.57.1',
    store: {
      getJson: <T>(k: string) => (store.get(k) as T) ?? null,
      setJson: (k, v) => void store.set(k, v),
    },
    enabled: () => options.enabled ?? true,
    perRound: 1,
  });
  return {
    producer,
    store,
    commands,
    setSnapshot: (s: ContainerSnapshot) => (snapshot = s),
  };
}

describe('image scan producer', () => {
  it('lists each running image once', () => {
    const images = imagesInUse(
      snapshotOf([
        container({}),
        container({ name: 'b' }),
        container({ name: 'c', state: 'exited' }),
      ]),
    );
    expect(images).toEqual([
      { imageId: 'sha256:aaaaaaaaaaaaaaaa', image: 'nginx:alpine', containers: ['web', 'b'] },
    ]);
  });

  it('scans a few images per round and turns serious ones into findings', async () => {
    const h = harness();
    const [first] = await h.producer.run(10_000);
    expect(h.commands).toHaveLength(1);
    expect(first!.drafts).toHaveLength(1);
    expect(first!.drafts[0]).toMatchObject({
      key: 'image:aaaaaaaaaaaa',
      source: 'trivy',
      severity: 'high',
      category: 'vulnerable-package',
      scope: 'images',
    });
    expect(first!.drafts[0]!.detail).toContain('web, web2');
    expect(first!.coverage![0]!.note).toContain('1 of 2 images scanned');
    await h.producer.run(20_000);
    expect(h.commands).toHaveLength(2);
    // Both are fresh now: nothing is scanned again until a day has passed.
    await h.producer.run(30_000);
    expect(h.commands).toHaveLength(2);
    expect(h.producer.scan('h1', 'sha256:bbbbbbbbbbbbbbbb')?.counts.CRITICAL).toBe(1);
  });

  it('stores a failure and does not raise a finding from it', async () => {
    const h = harness({ output: 'FATAL boom' });
    const [result] = await h.producer.run(10_000);
    expect(result!.drafts).toEqual([]);
    expect(result!.coverage![0]!.ok).toBe(false);
    expect((h.store.get('imagescan:h1:sha256:aaaaaaaaaaaaaaaa') as ImageScan).error).toBe(
      'FATAL boom',
    );
  });

  it('scans nothing when switched off or when Trivy is missing', async () => {
    const off = harness({ enabled: false });
    const [r] = await off.producer.run(10_000);
    expect(off.commands).toEqual([]);
    expect(r!.coverage![0]!.note).toContain('scanning is off');
    const missing = harness({ canScan: false });
    const [m] = await missing.producer.run(10_000);
    expect(missing.commands).toEqual([]);
    expect(m!.checkedScopes).toEqual([]);
  });
});
