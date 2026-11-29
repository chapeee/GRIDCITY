/**
 * Change tracking: what changed on each server, in one shape whatever saw it.
 * GRIDCITY compares what it reads over SSH (containers, ports, packages,
 * boot time) with the previous reading, and adds what people and AI agents
 * did through GRIDCITY from the audit log. Answers "what changed before this
 * broke?".
 */

export const CHANGE_KINDS = [
  'container-deployed',
  'container-added',
  'container-removed',
  'reboot',
  'port-opened',
  'port-closed',
  'package-installed',
  'package-removed',
  'package-upgraded',
  'action',
] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export interface ChangeEvent {
  /** Database id; 0 for changes taken from the audit log. */
  id: number;
  /** When GRIDCITY noticed it (or when it happened, for reboots and audited actions). */
  at: number;
  hostId: string;
  kind: ChangeKind;
  /** What changed: a container, "tcp/8080", a package name, the server. */
  subject: string;
  /** Before and after, where there is one ("nginx:1.25 (a1b2c3d4e5f6)", "1.2.3-1"). */
  from: string | null;
  to: string | null;
  /** One readable line. */
  detail: string;
  /** observed: GRIDCITY saw it on the server. gridcity: done through GRIDCITY (audit log). */
  source: 'observed' | 'gridcity';
}

export interface ChangesView {
  changes: ChangeEvent[];
  /** Per server, when each kind of check first ran: changes before that cannot be known. */
  trackingSince: Record<string, number>;
  demo: boolean;
}

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  'container-deployed': 'deployed',
  'container-added': 'container added',
  'container-removed': 'container removed',
  reboot: 'rebooted',
  'port-opened': 'port opened',
  'port-closed': 'port closed',
  'package-installed': 'package installed',
  'package-removed': 'package removed',
  'package-upgraded': 'package changed',
  action: 'action',
};
