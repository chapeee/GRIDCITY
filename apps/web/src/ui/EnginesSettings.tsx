import { useEffect, useState } from 'react';
import { imagesApi } from '../data/containers-api';
import { useServerLink } from '../data/server-link';
import { useUiStore } from './ui-store';

/**
 * Settings → Engines: whether GRIDCITY scans container images with Trivy
 * (off until someone switches it on; saved on the server and audited), and
 * whether the Engines panel lists engines that are not installed (this
 * browser only).
 */
export function EnginesSettings() {
  const live = useServerLink((link) => link.source === 'server');
  const showMissing = useUiStore((store) => store.showMissingEngines);
  const [scanning, setScanning] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    imagesApi
      .settings()
      .then((s) => !cancelled && setScanning(s.enabled))
      .catch((reason: Error) => !cancelled && setError(reason.message));
    return () => {
      cancelled = true;
    };
  }, [live]);

  const changeScanning = async (next: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setScanning((await imagesApi.setEnabled(next)).enabled);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <fieldset className="settings-form">
      <legend>Engines</legend>
      {live && scanning !== null && (
        <label className="alerts-check">
          <input
            type="checkbox"
            checked={scanning}
            disabled={busy}
            onChange={(event) => void changeScanning(event.target.checked)}
          />
          <span>Scan container images for vulnerabilities with Trivy</span>
        </label>
      )}
      {live && (
        <p className="settings-help">
          Off by default. When on, GRIDCITY scans a couple of images per server every 15 minutes, at
          the lowest CPU priority, only where Trivy is installed. Images never leave the server.
          Switching it off keeps existing findings as they are.
        </p>
      )}
      <label className="alerts-check">
        <input
          type="checkbox"
          checked={showMissing}
          onChange={(event) => useUiStore.getState().setShowMissingEngines(event.target.checked)}
        />
        <span>Show engines that are not installed in the Engines panel</span>
      </label>
      {error && <p className="audit-error">{error}</p>}
    </fieldset>
  );
}
