/**
 * Container image vulnerability scans in GRIDCITY's own shape. Today Trivy
 * produces them; the browser and the AI tools never see Trivy's format.
 */

export const VULN_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const;
export type VulnSeverity = (typeof VULN_SEVERITIES)[number];

export interface ImageVulnerability {
  /** CVE or advisory id. */
  id: string;
  pkg: string;
  installed: string;
  /** null: no fixed version published yet. */
  fixed: string | null;
  severity: VulnSeverity;
  title: string | null;
  url: string | null;
  /** Where in the image: "nginx:1.25 (debian 12.5)", "usr/lib/node_modules/…". */
  target: string;
}

export interface ImageScan {
  hostId: string;
  /** sha256:… — scans are kept per image, so a new image is scanned again. */
  imageId: string;
  image: string;
  scannedAt: number;
  engine: string;
  engineVersion: string | null;
  /** The image's OS as the scanner saw it ("debian 12.5"). */
  os: string | null;
  counts: Record<VulnSeverity, number>;
  /** Vulnerabilities with a fixed version available. */
  fixable: number;
  /** Worst first; capped (see `truncated`). */
  vulnerabilities: ImageVulnerability[];
  truncated: boolean;
  /** The scan failed: why. Counts are then all zero and mean nothing. */
  error: string | null;
}

export function emptyCounts(): Record<VulnSeverity, number> {
  return { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 };
}
