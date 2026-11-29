import {
  ENGINE_CATALOG,
  type EngineCapability,
  type EngineRecord,
  type EngineStatus,
} from '@app/shared';

/**
 * One read-only script that finds every engine GRIDCITY can use on a server
 * and what this SSH user may do with it. It only runs `--version`-style and
 * list commands, and `sudo -n` (never a password prompt).
 *
 * Output, one line each: `@@engine <id> <status> <version|->`,
 * `@@cap <id> <capability...>`, `@@note <id> <text>`, `@@sudo <id>`.
 */
export const ENGINE_PROBE_SCRIPT = `export LC_ALL=C
first() { head -n1 | tr -d '\\r' | cut -c1-60; }
# Docker
if command -v docker >/dev/null 2>&1; then
  O=$(docker version --format '{{.Server.Version}}' 2>&1)
  if [ $? -eq 0 ]; then echo "@@engine docker active $(printf '%s' "$O" | first)"; echo '@@cap docker container.read container.logs container.write'
  elif O2=$(sudo -n docker version --format '{{.Server.Version}}' 2>/dev/null); then echo "@@engine docker active $(printf '%s' "$O2" | first)"; echo '@@cap docker container.read container.logs container.write'; echo '@@sudo docker'
  elif printf '%s' "$O" | grep -qi 'permission denied'; then V=$(docker --version 2>/dev/null | sed -n 's/.*version \\([^,]*\\).*/\\1/p'); echo "@@engine docker denied \${V:--}"; echo '@@note docker this SSH user may not use Docker: add it to the "docker" group, or allow sudo for docker without a password'
  else echo '@@engine docker error -'; echo "@@note docker the Docker daemon does not answer: $(printf '%s' "$O" | tail -n1 | cut -c1-120)"; fi
else echo '@@engine docker missing -'; fi
# Podman
if command -v podman >/dev/null 2>&1; then
  if V=$(podman version --format '{{.Client.Version}}' 2>/dev/null); then echo "@@engine podman active $(printf '%s' "$V" | first)"; echo '@@cap podman container.read container.logs container.write'
  else echo '@@engine podman error -'; echo '@@note podman podman is installed but did not answer'; fi
else echo '@@engine podman missing -'; fi
# Kubernetes
if command -v kubectl >/dev/null 2>&1; then
  K=$(kubectl version -o json --request-timeout=5s 2>/dev/null)
  if printf '%s' "$K" | grep -q '"serverVersion"'; then V=$(printf '%s' "$K" | tr -d ' \\n' | sed -n 's/.*"serverVersion":{[^}]*"gitVersion":"\\([^"]*\\)".*/\\1/p'); echo "@@engine kubernetes active \${V:--}"; echo '@@cap kubernetes pods.read'
  else echo '@@engine kubernetes degraded -'; echo "@@note kubernetes kubectl is installed but cannot reach a cluster with this user's kubeconfig"; fi
else echo '@@engine kubernetes missing -'; fi
# Trivy
if command -v trivy >/dev/null 2>&1; then
  V=$(trivy --version 2>/dev/null | sed -n 's/^Version: *//p' | first)
  if sudo -n true 2>/dev/null && sudo -n trivy --version >/dev/null 2>&1; then echo '@@sudo trivy'; fi
  echo "@@engine trivy active \${V:--}"; echo '@@cap trivy image.scan'
else echo '@@engine trivy missing -'; fi
# CrowdSec
if command -v cscli >/dev/null 2>&1; then
  if cscli decisions list -o json >/dev/null 2>&1; then echo "@@engine crowdsec active $(cscli version 2>&1 | sed -n 's/^version: *//p' | first)"; echo '@@cap crowdsec security.decisions.read'
  elif sudo -n cscli decisions list -o json >/dev/null 2>&1; then echo "@@engine crowdsec active $(sudo -n cscli version 2>&1 | sed -n 's/^version: *//p' | first)"; echo '@@cap crowdsec security.decisions.read'; echo '@@sudo crowdsec'
  else echo '@@engine crowdsec denied -'; echo '@@note crowdsec cscli needs root: allow sudo for cscli without a password'; fi
else echo '@@engine crowdsec missing -'; fi
# Fail2ban
if command -v fail2ban-client >/dev/null 2>&1; then
  if fail2ban-client ping >/dev/null 2>&1; then echo "@@engine fail2ban active $(fail2ban-client version 2>/dev/null | first)"; echo '@@cap fail2ban security.bans.read'
  elif sudo -n fail2ban-client ping >/dev/null 2>&1; then echo "@@engine fail2ban active $(sudo -n fail2ban-client version 2>/dev/null | first)"; echo '@@cap fail2ban security.bans.read'; echo '@@sudo fail2ban'
  else echo '@@engine fail2ban denied -'; echo '@@note fail2ban fail2ban-client needs root: allow sudo for fail2ban-client without a password'; fi
else echo '@@engine fail2ban missing -'; fi
# systemd and its journal
if command -v systemctl >/dev/null 2>&1; then
  echo "@@engine systemd active $(systemctl --version 2>/dev/null | first | awk '{print $2}')"; echo '@@cap systemd services.read'
else echo '@@engine systemd missing -'; fi
if command -v journalctl >/dev/null 2>&1; then
  V=$(journalctl --version 2>/dev/null | first | awk '{print $2}')
  if [ "$(id -u)" = 0 ] || id -nG 2>/dev/null | grep -qwE 'systemd-journal|adm|wheel'; then echo "@@engine journald active \${V:--}"; echo '@@cap journald logs.journal.read'
  else echo "@@engine journald denied \${V:--}"; echo '@@note journald this user may not read the system journal: add it to the "systemd-journal" or "adm" group'; fi
else echo '@@engine journald missing -'; fi
# restic
if command -v restic >/dev/null 2>&1; then echo "@@engine restic active $(restic version 2>/dev/null | first | awk '{print $2}')"; echo '@@cap restic backup.snapshots.read'
else echo '@@engine restic missing -'; fi
echo '@@end'
`;

const STATUSES = new Set<EngineStatus>(['active', 'denied', 'missing', 'degraded', 'error']);
const KNOWN = new Set(ENGINE_CATALOG.map((m) => m.id));

export interface ProbeResult {
  engines: Omit<EngineRecord, 'lastSuccessAt'>[];
  /** Engines this user reaches through `sudo -n`. */
  viaSudo: string[];
}

/** Reads the probe's output; null when it did not finish. */
export function parseProbe(output: string): ProbeResult | null {
  if (!output.includes('@@end')) return null;
  const records = new Map<string, Omit<EngineRecord, 'lastSuccessAt'>>();
  const viaSudo: string[] = [];
  for (const raw of output.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    const engine = /^@@engine (\S+) (\S+) (.+)$/.exec(line);
    if (engine) {
      const [, id, status, version] = engine;
      if (!KNOWN.has(id!) || !STATUSES.has(status as EngineStatus)) continue;
      records.set(id!, {
        engineId: id!,
        status: status as EngineStatus,
        version: version === '-' ? null : version!.trim().slice(0, 60),
        capabilities: [],
        note: null,
      });
      continue;
    }
    const cap = /^@@cap (\S+) (.+)$/.exec(line);
    if (cap) {
      const record = records.get(cap[1]!);
      const allowed = ENGINE_CATALOG.find((m) => m.id === cap[1])?.capabilities ?? [];
      if (record) {
        const found = cap[2]!
          .split(/\s+/)
          .filter((c): c is EngineCapability => allowed.includes(c as EngineCapability));
        record.capabilities = [...new Set([...record.capabilities, ...found])];
      }
      continue;
    }
    const note = /^@@note (\S+) (.+)$/.exec(line);
    if (note) {
      const record = records.get(note[1]!);
      if (record) record.note = record.note ? `${record.note}; ${note[2]}` : note[2]!.slice(0, 300);
      continue;
    }
    const sudo = /^@@sudo (\S+)$/.exec(line);
    if (sudo && KNOWN.has(sudo[1]!)) viaSudo.push(sudo[1]!);
  }
  // Trivy scans images through Docker or Podman: without either it cannot scan them.
  const trivy = records.get('trivy');
  const containerEngine = ['docker', 'podman'].some((id) => records.get(id)?.status === 'active');
  if (trivy?.status === 'active' && !containerEngine) {
    trivy.status = 'degraded';
    trivy.capabilities = [];
    trivy.note = 'installed, but it needs Docker or Podman access to scan container images';
  }
  return { engines: [...records.values()], viaSudo };
}
