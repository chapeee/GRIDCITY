import {
  actionsFor,
  DISRUPTIVE_CONTAINER_ACTIONS,
  hasCapability,
  type ServerEngines,
  type ContainerAction,
  type ContainerActionResult,
  type ContainerDetails,
  type ContainerLogs,
  type VulnSeverity,
} from '@app/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { containersApi, imagesApi, type ContainerVulnerabilities } from '../data/containers-api';
import { enginesApi } from '../data/engines-api';
import { useFleetStore } from '../data/fleet-store';
import { useServerLink } from '../data/server-link';
import { useUiStore } from './ui-store';

const LABEL: Record<ContainerAction, string> = {
  start: 'Start',
  stop: 'Stop',
  restart: 'Restart',
  pause: 'Pause',
  unpause: 'Resume',
};
const TAILS = [100, 500, 2000] as const;
const formatTimestamp = (ms: number) => new Date(ms).toLocaleString();
const SINCE = [null, '15m', '1h', '24h'] as const;

/**
 * One container: what it is, its logs, and start / stop / restart / pause.
 * Disruptive actions ask once more here; every action is checked afterwards
 * and shown as verified only when GRIDCITY saw the result itself.
 */
export function ContainerPanel() {
  const target = useUiStore((store) => store.containerTarget);
  return (
    <AnimatePresence>
      {target && (
        <motion.section
          key={`${target.hostId}/${target.name}`}
          className="security-panel container-panel"
          aria-label={`Container ${target.name}`}
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ duration: 0.18 }}
        >
          <ContainerView hostId={target.hostId} name={target.name} />
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function ContainerView({ hostId, name }: { hostId: string; name: string }) {
  const live = useServerLink((link) => link.source === 'server');
  const hostName = useFleetStore((store) => store.hosts.find((h) => h.id === hostId)?.name);
  const [tab, setTab] = useState<'logs' | 'details' | 'vulnerabilities'>('logs');
  const [details, setDetails] = useState<ContainerDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<ContainerAction | null>(null);
  const [running, setRunning] = useState<ContainerAction | null>(null);
  const [result, setResult] = useState<ContainerActionResult | null>(null);

  const [version, setVersion] = useState(0);
  const [engines, setEngines] = useState<ServerEngines | null>(null);
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    enginesApi
      .load()
      .then(
        (view) => !cancelled && setEngines(view.servers.find((s) => s.hostId === hostId) ?? null),
      )
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [hostId, live]);
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    containersApi
      .inspect(hostId, name)
      .then((d) => {
        if (cancelled) return;
        setDetails(d);
        setError(null);
      })
      .catch((reason: Error) => !cancelled && setError(reason.message));
    return () => {
      cancelled = true;
    };
  }, [hostId, name, live, version]);

  const act = async (action: ContainerAction) => {
    setConfirming(null);
    setRunning(action);
    setResult(null);
    setError(null);
    try {
      setResult(await containersApi.act(hostId, name, action));
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setRunning(null);
      setVersion((v) => v + 1);
    }
  };

  const close = () => useUiStore.getState().openContainer(null);
  // Capability-based: no buttons where the registry found this user may not change containers.
  const writable = !engines?.checkedAt || hasCapability(engines, 'container.write');
  const actions = details && writable ? actionsFor(details.state) : [];

  return (
    <>
      <header className="audit-header">
        <h2>
          {name}
          <span className="alerts-meta"> on {hostName ?? hostId}</span>
        </h2>
        <div className="audit-actions">
          <button type="button" onClick={close}>
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      {!live ? (
        <p className="audit-note">DEMO DATA: there are no real containers to manage.</p>
      ) : (
        <>
          {details && (
            <p className="container-state">
              <span className={`container-badge is-${details.state}`}>{details.state}</span>
              {details.health && (
                <span className={`container-badge is-${details.health}`}>{details.health}</span>
              )}
              <span className="alerts-meta">
                {details.image} · {details.engine}
                {details.compose &&
                  ` · compose ${details.compose.project}/${details.compose.service}`}
                {details.restartCount > 0 && ` · ${details.restartCount} restarts`}
              </span>
            </p>
          )}
          {!writable && (
            <p className="settings-help is-warning">
              Read-only here: this SSH user may not change containers on this server (see Engines).
            </p>
          )}
          <div className="container-actions" role="group" aria-label="Actions">
            {actions.map((action) =>
              confirming === action ? (
                <span key={action} className="container-confirm">
                  {LABEL[action]} {name}?
                  <button type="button" className="button-danger" onClick={() => void act(action)}>
                    Yes, {LABEL[action].toLowerCase()}
                  </button>
                  <button type="button" onClick={() => setConfirming(null)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  key={action}
                  type="button"
                  disabled={running !== null}
                  onClick={() =>
                    DISRUPTIVE_CONTAINER_ACTIONS.has(action)
                      ? setConfirming(action)
                      : void act(action)
                  }
                >
                  {running === action ? `${LABEL[action]}ing…` : LABEL[action]}
                </button>
              ),
            )}
          </div>
          {running && (
            <p className="settings-help">
              Sent. Watching the container until the result is proven (up to a minute with a health
              check)…
            </p>
          )}
          {result && <ActionOutcome result={result} />}
          {error && <p className="audit-error">{error}</p>}
          <span className="segmented container-tabs">
            <button type="button" aria-pressed={tab === 'logs'} onClick={() => setTab('logs')}>
              Logs
            </button>
            <button
              type="button"
              aria-pressed={tab === 'details'}
              onClick={() => setTab('details')}
            >
              Details
            </button>
            <button
              type="button"
              aria-pressed={tab === 'vulnerabilities'}
              onClick={() => setTab('vulnerabilities')}
            >
              Vulnerabilities
            </button>
          </span>
          {tab === 'logs' ? (
            <LogsView hostId={hostId} name={name} />
          ) : tab === 'vulnerabilities' ? (
            <VulnerabilitiesView
              hostId={hostId}
              name={name}
              canScan={!engines?.checkedAt || hasCapability(engines, 'image.scan')}
            />
          ) : details ? (
            <DetailsView details={details} />
          ) : null}
        </>
      )}
    </>
  );
}

function ActionOutcome({ result }: { result: ContainerActionResult }) {
  const v = result.verification;
  const tone = !result.accepted ? 'is-alert' : v.verified ? 'is-ok' : 'is-warning';
  const title = !result.accepted
    ? `${LABEL[result.action]} refused`
    : v.verified
      ? `${LABEL[result.action]}: verified`
      : `${LABEL[result.action]} sent, NOT verified`;
  return (
    <p className={`container-outcome ${tone}`} role="status">
      <strong>{title}</strong> {v.detail}{' '}
      <span className="alerts-meta">
        ({(result.durationMs / 1000).toFixed(1)} s, in the audit log)
      </span>
    </p>
  );
}

function LogsView({ hostId, name }: { hostId: string; name: string }) {
  const [tail, setTail] = useState<(typeof TAILS)[number]>(100);
  const [since, setSince] = useState<(typeof SINCE)[number]>(null);
  const [logs, setLogs] = useState<ContainerLogs | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const load = () => {
    setLoading(true);
    setVersion((v) => v + 1);
  };

  useEffect(() => {
    let cancelled = false;
    containersApi
      .logs(hostId, name, tail, since)
      .then((l) => {
        if (cancelled) return;
        setLogs(l);
        setError(null);
      })
      .catch((reason: Error) => !cancelled && setError(reason.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [hostId, name, tail, since, version]);

  return (
    <div className="container-logs">
      <div className="logs-options">
        <span className="segmented">
          {TAILS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={tail === value}
              onClick={() => {
                setLoading(true);
                setTail(value);
              }}
            >
              {value} lines
            </button>
          ))}
        </span>
        <span className="segmented">
          {SINCE.map((value) => (
            <button
              key={value ?? 'all'}
              type="button"
              aria-pressed={since === value}
              onClick={() => {
                setLoading(true);
                setSince(value);
              }}
            >
              {value ?? 'any time'}
            </button>
          ))}
        </span>
        <button type="button" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>
      {error && <p className="audit-error">{error}</p>}
      {logs && (
        <>
          {logs.truncated && <p className="settings-help">Showing the newest 2 MB.</p>}
          <pre className="logs-lines">
            {logs.lines.length === 0 ? 'No log lines.' : logs.lines.join('\n')}
          </pre>
        </>
      )}
    </div>
  );
}

const SEVERITY_ORDER: VulnSeverity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];

function VulnerabilitiesView({
  hostId,
  name,
  canScan,
}: {
  hostId: string;
  name: string;
  canScan: boolean;
}) {
  const [data, setData] = useState<ContainerVulnerabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'serious' | 'all'>('serious');
  const [version, setVersion] = useState(0);
  const [requested, setRequested] = useState(false);

  useEffect(() => {
    let cancelled = false;
    containersApi
      .vulnerabilities(hostId, name)
      .then((d) => {
        if (cancelled) return;
        setData(d);
        setError(null);
      })
      .catch((reason: Error) => !cancelled && setError(reason.message));
    return () => {
      cancelled = true;
    };
  }, [hostId, name, version]);

  const scanNow = async () => {
    setError(null);
    try {
      await imagesApi.scanNow();
      setRequested(true);
    } catch (reason) {
      setError((reason as Error).message);
    }
  };

  const scan = data?.scan ?? null;
  const rows =
    scan?.vulnerabilities.filter(
      (v) => filter === 'all' || v.severity === 'CRITICAL' || v.severity === 'HIGH',
    ) ?? [];

  return (
    <div className="container-details">
      {error && <p className="audit-error">{error}</p>}
      {!canScan && (
        <p className="settings-help is-warning">
          Trivy is not installed on this server, or cannot read its images with this SSH user. See
          Engines for how to add it (free, Apache-2.0, runs on the server).
        </p>
      )}
      {data && !data.enabled && (
        <p className="settings-help">
          Image scanning is off.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => useUiStore.getState().setSettingsOpen(true)}
          >
            Turn it on in Settings → Engines
          </button>
        </p>
      )}
      {data && canScan && data.enabled && !scan && (
        <p className="settings-help">
          Not scanned yet. GRIDCITY scans a couple of images per server every 15 minutes, at the
          lowest CPU priority.
        </p>
      )}
      {scan?.error && (
        <p className="settings-help is-warning">
          The last scan failed ({formatTimestamp(scan.scannedAt)}): {scan.error}. It is retried
          later.
        </p>
      )}
      {scan && !scan.error && (
        <>
          <p className="vuln-summary">
            {SEVERITY_ORDER.filter((s) => s !== 'UNKNOWN' || scan.counts.UNKNOWN > 0).map((s) => (
              <span key={s} className={`vuln-count is-${s.toLowerCase()}`}>
                {scan.counts[s]} {s.toLowerCase()}
              </span>
            ))}
          </p>
          <p className="alerts-meta">
            {scan.image} · {scan.os ?? 'unknown OS'} · {scan.fixable} with a fix · scanned{' '}
            {formatTimestamp(scan.scannedAt)} by {scan.engine} {scan.engineVersion ?? ''}
          </p>
        </>
      )}
      <div className="logs-options">
        {scan && !scan.error && (
          <span className="segmented">
            <button
              type="button"
              aria-pressed={filter === 'serious'}
              onClick={() => setFilter('serious')}
            >
              Critical and high
            </button>
            <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
              All
            </button>
          </span>
        )}
        {canScan && data?.enabled && (
          <button type="button" onClick={() => void scanNow()} disabled={requested}>
            {requested ? 'Scan started' : 'Scan now'}
          </button>
        )}
        <button type="button" onClick={() => setVersion((v) => v + 1)}>
          Refresh
        </button>
      </div>
      {requested && (
        <p className="settings-help">
          Scanning in the background (a large image can take a few minutes the first time, while
          Trivy downloads its database). Refresh to see the result.
        </p>
      )}
      {scan && !scan.error && rows.length === 0 && (
        <p className="hud-muted">
          {filter === 'serious' ? 'No critical or high vulnerabilities.' : 'No vulnerabilities.'}
        </p>
      )}
      {rows.length > 0 && (
        <table className="engines-table vuln-table">
          <thead>
            <tr>
              <th>Severity</th>
              <th>Id</th>
              <th>Package</th>
              <th>Installed</th>
              <th>Fixed in</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((v) => (
              <tr key={`${v.id}-${v.pkg}-${v.target}`}>
                <td>
                  <span className={`vuln-count is-${v.severity.toLowerCase()}`}>
                    {v.severity.toLowerCase()}
                  </span>
                </td>
                <td>
                  {v.url ? (
                    <a href={v.url} target="_blank" rel="noreferrer" title={v.title ?? undefined}>
                      {v.id}
                    </a>
                  ) : (
                    <span title={v.title ?? undefined}>{v.id}</span>
                  )}
                </td>
                <td>{v.pkg}</td>
                <td className="engines-version">{v.installed}</td>
                <td className="engines-version">{v.fixed ?? 'no fix yet'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {scan?.truncated && (
        <p className="settings-help">
          Showing the worst {scan.vulnerabilities.length}; the counts above cover all of them.
        </p>
      )}
    </div>
  );
}

function DetailsView({ details }: { details: ContainerDetails }) {
  const rows: [string, string][] = [
    ['Id', details.id],
    ['Image', details.image],
    ['Image id', details.imageId.replace(/^sha256:/, '').slice(0, 12) || '—'],
    ['Created', details.created ? formatTimestamp(details.created) : '—'],
    ['Started', details.startedAt ? formatTimestamp(details.startedAt) : '—'],
    ['Last exit code', String(details.exitCode)],
    ['Restart policy', details.restartPolicy],
    ['Command', details.command || '—'],
    ['Networks', details.networks.join(', ') || '—'],
  ];
  return (
    <div className="container-details">
      <dl className="container-grid">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <h3>Ports</h3>
      {details.ports.length === 0 ? (
        <p className="hud-muted">None published.</p>
      ) : (
        <ul className="container-list">
          {details.ports.map((p) => (
            <li key={`${p.container}-${p.host}`}>
              {p.container} {p.host ? `→ ${p.host}` : '(not published)'}
            </li>
          ))}
        </ul>
      )}
      <h3>Mounts</h3>
      {details.mounts.length === 0 ? (
        <p className="hud-muted">None.</p>
      ) : (
        <ul className="container-list">
          {details.mounts.map((m) => (
            <li key={m.destination}>
              {m.destination} ← {m.source}{' '}
              <small>
                ({m.type}, {m.mode})
              </small>
            </li>
          ))}
        </ul>
      )}
      <h3>Environment</h3>
      <p className="settings-help">
        Variable names only: values often hold passwords and never leave the server.
      </p>
      <p className="hud-ports">
        {details.envNames.map((env) => (
          <span key={env} className="hud-port">
            {env}
          </span>
        ))}
      </p>
      {details.healthLog.length > 0 && (
        <>
          <h3>Health checks</h3>
          <ul className="container-list">
            {details.healthLog.map((entry, index) => (
              <li key={index} className={entry.exitCode === 0 ? undefined : 'is-warning'}>
                {entry.at ? formatTimestamp(entry.at) : ''} exit {entry.exitCode}
                {entry.output && <small> {entry.output}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
