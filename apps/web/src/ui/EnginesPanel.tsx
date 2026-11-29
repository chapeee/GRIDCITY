import type { EngineManifest, EngineRecord, EnginesView, ServerEngines } from '@app/shared';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { enginesApi } from '../data/engines-api';
import { canSolve, solveRequest, solveTitle } from './engine-solve';
import { formatDurationShort } from './format';
import { useNow } from './use-now';
import { useUiStore } from './ui-store';

const STATUS_LABEL: Record<EngineRecord['status'], string> = {
  active: 'active',
  degraded: 'degraded',
  denied: 'no access',
  error: 'error',
  missing: 'not installed',
};

/**
 * The engine registry: per server, which specialised tools GRIDCITY can use
 * (Docker, Trivy, CrowdSec…), their versions, the capabilities this SSH user
 * really has, when each last worked, and how to fix the ones that do not.
 * Features appear in the city only where their capability exists.
 */
export function EnginesPanel() {
  const open = useUiStore((store) => store.enginesOpen);
  return (
    <AnimatePresence>
      {open && (
        <motion.section
          className="security-panel engines-panel"
          aria-label="Engines"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ duration: 0.18 }}
        >
          <EnginesView />
        </motion.section>
      )}
    </AnimatePresence>
  );
}

function EnginesView() {
  const [view, setView] = useState<EnginesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const showMissing = useUiStore((store) => store.showMissingEngines);
  const [manifest, setManifest] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    enginesApi
      .load()
      .then((v) => !cancelled && setView(v))
      .catch((reason: Error) => !cancelled && setError(reason.message));
    return () => {
      cancelled = true;
    };
  }, []);

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      setView(await enginesApi.check());
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setChecking(false);
    }
  };

  const catalog = new Map(view?.catalog.map((m) => [m.id, m]) ?? []);
  const shown = manifest ? catalog.get(manifest) : undefined;

  return (
    <>
      <header className="audit-header">
        <h2>Engines</h2>
        <div className="audit-actions">
          {view && !view.demo && (
            <button type="button" onClick={() => void check()} disabled={checking}>
              {checking ? 'Checking…' : 'Check now'}
            </button>
          )}
          <button type="button" onClick={() => useUiStore.getState().setEnginesOpen(false)}>
            Close <kbd>Esc</kbd>
          </button>
        </div>
      </header>
      <p className="security-intro">
        The tools GRIDCITY drives on each server, found over SSH every 10 minutes. A feature shows
        only where its engine works with this SSH user&apos;s rights. All of them are open source
        and run on your servers; nothing is sent anywhere.
      </p>
      {error && <p className="audit-error">{error}</p>}
      {view?.demo && (
        <p className="audit-note">
          DEMO DATA: engines are discovered on real servers. The catalogue below is what GRIDCITY
          can use.
        </p>
      )}
      {view && !view.demo && (
        <p className="settings-help">
          Image scanning, and whether engines that are not installed are listed:{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => useUiStore.getState().setSettingsOpen(true)}
          >
            Settings → Engines
          </button>
        </p>
      )}
      {view?.servers.map((server) => (
        <ServerBlock
          key={server.hostId}
          server={server}
          catalog={catalog}
          showMissing={showMissing}
          onManifest={setManifest}
        />
      ))}
      {view && view.servers.length === 0 && !view.demo && (
        <p className="hud-muted">No servers yet.</p>
      )}
      <h3 className="engines-catalog-title">Catalogue</h3>
      <p className="engines-catalog">
        {view?.catalog.map((m) => (
          <button
            key={m.id}
            type="button"
            className="hud-port"
            aria-pressed={manifest === m.id}
            onClick={() => setManifest(manifest === m.id ? null : m.id)}
          >
            {m.name}
          </button>
        ))}
      </p>
      {shown && <ManifestView manifest={shown} />}
    </>
  );
}

function ServerBlock({
  server,
  catalog,
  showMissing,
  onManifest,
}: {
  server: ServerEngines;
  catalog: Map<string, EngineManifest>;
  showMissing: boolean;
  onManifest(id: string): void;
}) {
  const now = useNow(30_000);
  const rows = server.engines.filter((e) => showMissing || e.status !== 'missing');
  return (
    <section className="engines-server">
      <h3>
        <button
          type="button"
          className="hud-link"
          onClick={() => useUiStore.getState().showBuilding(server.hostId)}
        >
          {server.hostName}
        </button>
        <span className="alerts-meta">
          {server.checkedAt
            ? `checked ${formatDurationShort(now - server.checkedAt)} ago`
            : 'not checked yet (connecting?)'}
        </span>
      </h3>
      {server.probeError && (
        <p className="settings-help is-warning">
          The last check failed: {server.probeError}
          {server.pausedUntil && server.pausedUntil > now
            ? ` · paused after repeated failures, next try in ${formatDurationShort(server.pausedUntil - now)} ("Check now" tries at once)`
            : ''}
        </p>
      )}
      {rows.length > 0 && (
        <table className="engines-table">
          <tbody>
            {rows.map((engine) => (
              <tr key={engine.engineId} className={`is-${engine.status}`}>
                <td>
                  <button
                    type="button"
                    className="hud-link"
                    onClick={() => onManifest(engine.engineId)}
                  >
                    {catalog.get(engine.engineId)?.name ?? engine.engineId}
                  </button>
                </td>
                <td>
                  <span className={`engine-status is-${engine.status}`}>
                    {STATUS_LABEL[engine.status]}
                  </span>
                </td>
                <td className="engines-version">{engine.version ?? ''}</td>
                <td>
                  {engine.capabilities.map((c) => (
                    <span key={c} className="engine-cap">
                      {c}
                    </span>
                  ))}
                  {engine.note && <small className="engine-note">{engine.note}</small>}
                  {engine.status === 'missing' && catalog.get(engine.engineId) && (
                    <small className="engine-note">
                      Install: {catalog.get(engine.engineId)!.install}
                    </small>
                  )}
                  {engine.status !== 'active' &&
                    engine.status !== 'missing' &&
                    engine.lastSuccessAt && (
                      <small className="engine-note">
                        last worked {formatDurationShort(now - engine.lastSuccessAt)} ago
                      </small>
                    )}
                </td>
                <td className="engines-solve">
                  {canSolve(engine, catalog.get(engine.engineId)) && (
                    <button
                      type="button"
                      title="Hand this to an AI agent: it looks first, explains the fix, and every command waits for your approval"
                      onClick={() => {
                        const manifest = catalog.get(engine.engineId);
                        useUiStore.getState().askAgent({
                          title: solveTitle(server, engine, manifest?.name ?? engine.engineId),
                          text: solveRequest(server, engine, manifest),
                        });
                      }}
                    >
                      {engine.status === 'missing' ? 'Install with AI' : 'Solve now'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function ManifestView({ manifest }: { manifest: EngineManifest }) {
  const rows: [string, string][] = [
    ['Integration', manifest.integration],
    ['Capabilities', manifest.capabilities.join(', ')],
    ['Needs', manifest.permissions],
    ['Reads', manifest.dataCollected],
    ['Cost on the server', manifest.resources],
    ['Security', manifest.security],
    ['Licence', manifest.licence],
    ['Install', manifest.install],
  ];
  return (
    <dl className="container-grid engines-manifest">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
      <div>
        <dt>Project</dt>
        <dd>
          <a href={manifest.homepage} target="_blank" rel="noreferrer">
            {manifest.homepage}
          </a>
        </dd>
      </div>
    </dl>
  );
}
