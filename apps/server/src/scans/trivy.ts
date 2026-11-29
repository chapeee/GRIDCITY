import {
  emptyCounts,
  VULN_SEVERITIES,
  type ImageScan,
  type ImageVulnerability,
  type VulnSeverity,
} from '@app/shared';

/** An image reference Docker and Trivy accept, with nothing a shell could read as syntax. */
const IMAGE_REF = /^[a-zA-Z0-9][a-zA-Z0-9._/:@+-]{0,254}$/;
/** Kept per image; the counts always cover everything. */
export const MAX_KEPT_VULNERABILITIES = 150;
/** Output larger than this is cut; a scan that big is reported, not parsed partially. */
const MAX_OUTPUT_BYTES = 40 * 1024 * 1024;

export function isImageRef(value: string): boolean {
  return IMAGE_REF.test(value) && !value.includes('..');
}

/**
 * The scan command: Trivy reads the image from the local Docker or Podman
 * (never pulls it from a registry), only looks for vulnerabilities, and runs
 * at the lowest CPU priority so production work comes first.
 */
export function trivyCommand(image: string, source: 'docker' | 'podman', sudo: boolean): string {
  if (!isImageRef(image)) throw new Error('not an image reference');
  return `${sudo ? 'sudo -n ' : ''}nice -n 19 trivy image --quiet --format json --scanners vuln --timeout 10m --image-src ${source} '${image}' 2>&1 | head -c ${MAX_OUTPUT_BYTES}`;
}

interface RawReport {
  Metadata?: { OS?: { Family?: string; Name?: string } };
  Results?: {
    Target?: string;
    Vulnerabilities?:
      | {
          VulnerabilityID?: string;
          PkgName?: string;
          InstalledVersion?: string;
          FixedVersion?: string;
          Severity?: string;
          Title?: string;
          PrimaryURL?: string;
        }[]
      | null;
  }[];
}

const RANK: Record<VulnSeverity, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, UNKNOWN: 4 };

/**
 * Trivy's JSON report as an {@link ImageScan}. Counts cover every finding
 * (the same CVE in two packages counts twice, as Trivy reports it); the list
 * keeps the worst ones with their source references.
 */
export function parseTrivyReport(
  output: string,
  base: Pick<ImageScan, 'hostId' | 'imageId' | 'image' | 'scannedAt' | 'engineVersion'>,
): ImageScan {
  const failed = (error: string): ImageScan => ({
    ...base,
    engine: 'trivy',
    os: null,
    counts: emptyCounts(),
    fixable: 0,
    vulnerabilities: [],
    truncated: false,
    error,
  });
  const start = output.indexOf('{');
  if (start < 0) {
    const message = output.trim().split('\n').filter(Boolean).at(-1) ?? 'no output';
    return failed(message.replace(/^\S+\s+(FATAL|ERROR)\s*/, '').slice(0, 300));
  }
  let report: RawReport;
  try {
    report = JSON.parse(output.slice(start)) as RawReport;
  } catch {
    return failed(
      Buffer.byteLength(output) >= MAX_OUTPUT_BYTES
        ? 'the report was too large to read'
        : 'Trivy answered something that is not a report',
    );
  }
  const counts = emptyCounts();
  let fixable = 0;
  const all: ImageVulnerability[] = [];
  for (const result of report.Results ?? []) {
    for (const v of result.Vulnerabilities ?? []) {
      const severity = (VULN_SEVERITIES as readonly string[]).includes(v.Severity ?? '')
        ? (v.Severity as VulnSeverity)
        : 'UNKNOWN';
      counts[severity]++;
      if (v.FixedVersion) fixable++;
      all.push({
        id: v.VulnerabilityID ?? '?',
        pkg: v.PkgName ?? '?',
        installed: v.InstalledVersion ?? '',
        fixed: v.FixedVersion || null,
        severity,
        title: v.Title?.slice(0, 200) ?? null,
        url: v.PrimaryURL && /^https:\/\//.test(v.PrimaryURL) ? v.PrimaryURL : null,
        target: result.Target ?? '',
      });
    }
  }
  all.sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] || Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)),
  );
  const os = report.Metadata?.OS;
  return {
    ...base,
    engine: 'trivy',
    os: os?.Family ? `${os.Family} ${os.Name ?? ''}`.trim() : null,
    counts,
    fixable,
    vulnerabilities: all.slice(0, MAX_KEPT_VULNERABILITIES),
    truncated: all.length > MAX_KEPT_VULNERABILITIES,
    error: null,
  };
}
