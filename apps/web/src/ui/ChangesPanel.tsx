import { CHANGE_LABEL, type ChangeEvent, type ChangesView } from '@app/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { useFleetStore } from '../data/fleet-store';
import { useServerLink } from '../data/server-link';
import { useUiStore } from './ui-store';

const WINDOWS = [
  { hours: 1, label: '1 h' },
  { hours: 24, label: '24 h' },
  { hours: 24 * 7, label: '7 days' },
  { hours: 24 * 30, label: '30 days' },
] as const;

async function loadChanges(hostId: string | null, hours: number): Promise<ChangesView> {
  const query = new URLSearchParams({ hours: String(hours), limit: '500' });
  if (hostId) query.set('hostId', hostId);
  const response = await fetch(`/api/changes?${query}`, { credentials: 'same-origin' });
  const body = (await response.json().catch(() => ({}))) as ChangesView & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `changes failed (${response.status})`);
  return body;
}

const TONE: Partial<Record<ChangeEvent['kind'], string>> = {
  reboot: 'is-warning',
  'port-opened': 'is-warning',
  'container-deployed': 'is-info',
  'container-removed': 'is-warning',
};

/**
 * What changed on the servers: deploys, containers, ports, packages and
 * reboots GRIDCITY saw, and what was done through GRIDCITY. Newest first.
 */
export function ChangesPanel() {
  const target = useUiStore((store) => store.changesTarget);
  return (
    <AnimatePresence>
      {target !== undefined && (
        <motion.section
          className="security-panel changes-panel"
          aria-label="Changes"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ duration: 0.18 }}
        >
          <ChangesList hostId={target} />
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function ChangesList({ hostId }: { hostId: string | null }) {
  const live = useServerLink((link) => link.source === 'server');
  const hosts = useFleetStore((store) => store.hosts);
  const [hours, setHours] = useState<number>(24);
  const [view, setView] = useState<ChangesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [showActions, setShowActions] = useState(true);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    loadChanges(hostId, hours)
      .then((v) => {
        if (cancelled) return;
        setView(v);
        setError(null);
      })
      .catch((reason: Error) => !cancelled && setError(reason.message));
    return () => {
      cancelled = true;
    };
  }, [hostId, hours, live, version]);

  const name = (id: string) => hosts.find((h) => h.id === id)?.name ?? id;
  const changes = (view?.changes ?? []).filter((c) => showActions || c.source === 'observed');
  const since = view
    ? Object.entries(view.trackingSince).filter(([id]) => !hostId || id === hostId)
    : [];

  return (
    <>
      <header className="audit-header">
        <h2>
          What changed
          {hostId && <span className="alerts-meta"> on {name(hostId)}</span>}
        </h2>
        <div className="audit-actions">
          {live && (
            <button type="button" onClick={() => setVersion((v) => v + 1)}>
              Refresh
            </button>
          )}
          <button type="button" onClick={() => useUiStore.getState().openChanges(undefined)}>
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      {!live ? (
        <p className="audit-note">
          DEMO DATA: changes are tracked on real servers (deploys, ports, packages, reboots).
        </p>
      ) : (
        <>
          <div className="logs-options">
            <select
              aria-label="Server"
              value={hostId ?? ''}
              onChange={(event) => useUiStore.getState().openChanges(event.target.value || null)}
            >
              <option value="">Every server</option>
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
            <span className="segmented">
              {WINDOWS.map((w) => (
                <button
                  key={w.hours}
                  type="button"
                  aria-pressed={hours === w.hours}
                  onClick={() => setHours(w.hours)}
                >
                  {w.label}
                </button>
              ))}
            </span>
          </div>
          <label className="alerts-check">
            <input
              type="checkbox"
              checked={showActions}
              onChange={(event) => setShowActions(event.target.checked)}
            />
            <span>Include actions taken through GRIDCITY</span>
          </label>
          {error && <p className="audit-error">{error}</p>}
          {view && changes.length === 0 && <p className="hud-muted">No changes in this window.</p>}
          {changes.length > 0 && (
            <ol className="changes-list">
              {changes.map((c, index) => (
                <li key={`${c.source}-${c.id}-${c.at}-${index}`} className={TONE[c.kind]}>
                  <time dateTime={new Date(c.at).toISOString()}>
                    {new Date(c.at).toLocaleString()}
                  </time>
                  <span className={`change-kind is-${c.source}`}>
                    {c.source === 'gridcity' ? c.subject : CHANGE_LABEL[c.kind]}
                  </span>
                  {!hostId && <span className="alerts-meta">{name(c.hostId)}</span>}
                  <span className="change-detail">{c.detail}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="settings-help">
            GRIDCITY compares each reading with the previous one: containers and ports about every
            minute, packages twice a day, reboots from the uptime.
            {since.length > 0 &&
              ` Tracking since ${since
                .map(
                  ([id, at]) => `${new Date(at).toLocaleString()}${hostId ? '' : ` (${name(id)})`}`,
                )
                .join(', ')}; nothing earlier is known.`}
          </p>
        </>
      )}
    </>
  );
}
