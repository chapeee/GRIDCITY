import { lookup } from 'node:dns/promises';
import {
  createDemoLinks,
  createDemoReplayFrame,
  DEMO_DISTRICTS,
  type ReplayFrame,
  createDemoHistory,
  DEFAULT_RESOURCE_THRESHOLDS,
  DEFAULT_STATUS_THRESHOLDS,
  type DoctorReport,
  type Host,
} from '@app/shared';
import { existsSync, statSync, unwatchFile, watchFile } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import packageJson from '../package.json' with { type: 'json' };
import { AcpBridge } from './agent/acp-bridge';
import { AGENT_DEFINITIONS, agentChoices } from './agent/agent-catalog';
import { AgentHub, registerAgentRoutes } from './agent/agent-hub';
import { ApprovalGate } from './agent/approvals';
import { FleetTools, type FleetAccess } from './agent/fleet-tools';
import { MCP_PATH, registerMcpEndpoint } from './agent/mcp-endpoint';
import { projectSlug, resolveAppPaths, type AppPaths } from './config/app-paths';
import type { ServerEnv } from './config/env';
import { loadHostsFile, type HostsConfig } from './config/hosts-file';
import { addHostToFile } from './config/hosts-writer';
import { editHostInFile, removeHostFromFile, setFileThresholds } from './config/hosts-editor';
import { importSshConfig } from './config/ssh-config-importer';
import { loadDistrictsFile } from './config/districts-file';
import { loadRunbooksFile } from './config/runbooks-file';
import { AlertCenter } from './alerts/alert-center';
import { loadVaultKey, SecretVault } from './storage/secret-vault';
import { sqliteDriver } from './storage/sqlite';

import { registerRunbookRoutes } from './http/runbook-routes';
import { registerDoctorRoutes } from './http/doctor-routes';
import { diagnoseResource } from './doctor/doctor';
import { diagnoseHost } from './doctor/ssh';
import { registerAlertRoutes } from './http/alert-routes';
import { registerExploreRoutes } from './http/explore-routes';
import { registerThreatRoutes } from './http/threat-routes';
import { defaultProbes } from './threats/exposure';
import { ThreatHub } from './threats/threat-hub';
import { applyFix, fixesFor } from './threats/fixes';
import { backupStore, createBackupProducer } from './insights/backups';
import { createDiskForecastProducer } from './insights/disk-forecast';
import { createExpiryProducer } from './insights/expiry';
import { createPackagesProducer } from './insights/packages';
import { createContainersProducer } from './insights/containers';
import { buildIncidentTimeline } from './insights/incident';
import { searchLogs } from './insights/log-search';
import { costAccounts, createCostsProducer } from './insights/costs';
import { readCertificate } from './connectors/tls-info';
import { ThreatStore } from './threats/threat-store';
import { registerResourceRoutes, testResource } from './http/resource-routes';
import { ExploreHub } from './explore/hub';
import { runningInContainer } from './doctor/ladder';
import { listLocalKeys } from './ssh/local-keys';
import { loadResourcesFile, type ResourcesConfig } from './config/resources-file';
import { createConnector, type ConnectorContext } from './connectors';
import { DemoFleetProvider } from './fleet/demo-fleet-provider';
import { DemoResourceProvider, ResourceFleet, type ResourceProvider } from './fleet/resource-fleet';
import type { FleetProvider } from './fleet/fleet-provider';
import { RealFleet } from './fleet/real-fleet';
import { StateHub } from './fleet/state-hub';
import { registerApiRoutes } from './http/api-routes';
import { registerConnectRoutes } from './http/connect-routes';
import { registerManageRoutes } from './http/manage-routes';
import { createApp } from './http/create-app';
import { registerStateSocket } from './http/state-socket';
import { registerTerminalSocket } from './http/terminal-socket';
import { buildAllowedOrigins } from './security/origin';
import { buildAuthOptions, defaultAgentSocket } from './ssh/auth-options';
import { HostConnection } from './ssh/host-connection';
import { readKnownHostsFiles } from './ssh/known-hosts-files';
import { testConnection } from './ssh/test-connection';
import { AuditLog } from './storage/audit-log';
import { openDatabase } from './storage/database';
import { LayoutStore } from './storage/layout-store';
import { SampleHistory } from './storage/sample-history';
import { AppSettingsStore } from './storage/app-settings';
import { StatusEvents } from './storage/status-events';
import { registerUpdateRoutes } from './http/update-routes';
import type { BackupEvent } from '@app/shared';
import { BackupEngine } from './backup/engine';
import { registerBackupRoutes } from './backup/routes';
import { BackupStore } from './backup/store';
import type { DestinationDeps } from './backup/destinations';
import { detectInstall, UpdateChecker, updateCheckLockedOff } from './updates/update-check';
import { ContainerService } from './containers/service';
import { registerContainerRoutes } from './containers/routes';
import { EngineRegistry } from './engines/registry';
import { registerEngineRoutes } from './engines/routes';
import { createImageScanProducer } from './scans/image-scan-producer';
import { registerScanRoutes } from './scans/routes';
import { ChangeStore, ChangeTracker, auditedChanges, mergeChanges } from './changes/tracker';
import { registerChangeRoutes } from './changes/routes';

/** How often hosts.yaml is checked for changes (polling works on every platform and in Docker). */
const HOSTS_FILE_POLL_MS = 2000;
const DAY_MS = 86_400_000;
/** Old history rows are deleted this often (and whenever retention changes). */
const HISTORY_PRUNE_MS = 60 * 60_000;

export interface StartServerOptions {
  env: ServerEnv;
  sessionToken: string;
  devMode: boolean;
}

export interface RunningServer {
  paths: AppPaths;
  hostCount: number;
  configErrors: string[];
  /** Problems in resources.yaml at startup (skipped entries or an unreadable file). */
  resourceErrors: string[];
  stop(): Promise<void>;
}

/** Assembles storage, fleet, state hub and HTTP app, and starts listening. */
export async function startServer({
  env,
  sessionToken,
  devMode,
}: StartServerOptions): Promise<RunningServer> {
  const homeDir = homedir();
  const paths = resolveAppPaths({
    projectName: env.PROJECT_NAME,
    env: process.env,
    platform: process.platform,
    homeDir,
  });

  const db = openDatabase(paths.databaseFile);
  const audit = new AuditLog(db);
  // History: metric buckets and status transitions, kept for the retention set in Settings.
  const appSettings = new AppSettingsStore(db);
  // Credentials typed in the app (database passwords, access keys, the alert webhook):
  // AES-256-GCM in the database, key in DATA_DIR/vault.key (or SECRETS_KEY).
  const vault = new SecretVault(
    db,
    loadVaultKey(join(paths.dataDir, 'vault.key'), process.env.SECRETS_KEY),
  );
  const retentionMs = () => appSettings.load().historyRetentionDays * DAY_MS;
  const history = new SampleHistory(db, { bucketMs: 30_000, retentionMs: retentionMs() });
  // Demo and real data never mix: demo incidents are generated, never recorded.
  const statusEvents = env.DATA_MODE === 'real' ? new StatusEvents(db) : undefined;
  const pruneHistory = () => {
    const now = Date.now();
    history.setRetention(retentionMs(), now);
    statusEvents?.prune(now - retentionMs());
  };
  pruneHistory();
  const pruneTimer = setInterval(pruneHistory, HISTORY_PRUNE_MS);

  const createRealFleet = (config: HostsConfig): RealFleet =>
    new RealFleet({
      hosts: config.hosts,
      thresholds: config.thresholds,
      audit,
      createConnection: (host: Host, onPhaseChange) =>
        new HostConnection({
          host,
          onPhaseChange,
          loadKnownHosts: () => readKnownHostsFiles(paths.knownHostsFiles),
          buildAuth: (target) =>
            buildAuthOptions(target.auth, {
              env: process.env,
              platform: process.platform,
              homeDir,
              sshDir: paths.sshDir,
            }),
        }),
    });

  let configErrors: string[] = [];
  let provider: FleetProvider;
  if (env.DATA_MODE === 'demo') {
    provider = new DemoFleetProvider();
  } else {
    const loaded = await loadHostsFile(paths.hostsFile);
    configErrors = loaded.ok ? [] : loaded.errors;
    // An invalid file starts an empty fleet and the errors are shown to the user.
    provider = createRealFleet(
      loaded.ok ? loaded.config : { hosts: [], thresholds: DEFAULT_STATUS_THRESHOLDS },
    );
  }

  // Databases, RDS and object storage (resources.yaml). Same truth rules as hosts.
  const connectorContext: ConnectorContext = {
    env: process.env,
    secrets: vault,
    homeDir,
    appName: env.PROJECT_NAME,
    now: Date.now,
  };
  // The Manage view: one session per database, bucket or Redis, opened on demand.
  const exploreHub = new ExploreHub(paths.resourcesFile, connectorContext);
  const buildResources = (
    config: ResourcesConfig,
    hostIds: ReadonlySet<string>,
  ): { provider: ResourceProvider; errors: string[] } => {
    const errors: string[] = [];
    const configs = config.resources.filter((resource) => {
      if (!hostIds.has(resource.id)) return true;
      errors.push(`resources: id "${resource.id}" is already used by a host in hosts.yaml`);
      return false;
    });
    return {
      provider: new ResourceFleet({
        configs,
        thresholds: config.thresholds,
        audit,
        createConnector: (resource) => createConnector(resource, connectorContext),
      }),
      errors,
    };
  };
  let resourceProvider: ResourceProvider;
  let resourceErrors: string[] = [];
  if (env.DATA_MODE === 'demo') {
    resourceProvider = new DemoResourceProvider();
  } else {
    const loaded = await loadResourcesFile(paths.resourcesFile);
    const built = buildResources(
      loaded.ok ? loaded.config : { resources: [], thresholds: DEFAULT_RESOURCE_THRESHOLDS },
      new Set(provider.hosts.map((host) => host.id)),
    );
    resourceProvider = built.provider;
    resourceErrors = loaded.ok ? [...loaded.skipped, ...built.errors] : loaded.errors;
  }

  // Districts (provider, region) and runbooks (saved commands), both optional files.
  // In demo mode the districts come with the demo city; runbooks are still yours.
  const loadDeclarations = async () => {
    const [districts, runbooks] = await Promise.all([
      env.DATA_MODE === 'demo'
        ? Promise.resolve({ ok: true as const, districts: DEMO_DISTRICTS })
        : loadDistrictsFile(paths.districtsFile),
      loadRunbooksFile(paths.runbooksFile),
    ]);
    const errors = [
      ...(districts.ok ? [] : [`districts.yaml has errors:\n${districts.errors.join('\n')}`]),
      ...(runbooks.ok ? [] : [`runbooks.yaml has errors:\n${runbooks.errors.join('\n')}`]),
    ];
    return {
      districts: districts.ok ? districts.districts : [],
      runbooks: runbooks.ok ? runbooks.runbooks : [],
      errors,
    };
  };
  const declarations = await loadDeclarations();

  // Alerts: email, chat, push services and subscribed browsers hear about every real
  // transition into or out of trouble, from the server, whether or not the app is open.
  // Channels are set in Settings (saved in the vault); ALERT_WEBHOOK_URL still works.
  const alerts = new AlertCenter({
    vault,
    projectName: env.PROJECT_NAME,
    environmentWebhook: env.ALERT_WEBHOOK_URL,
    log: (message) => console.warn(message),
  });

  // Attack and exposure findings (real data only); created once the hub exists.
  let threatHub: ThreatHub | null = null;
  let backups: ReturnType<typeof backupStore> | undefined;
  let containers: ReturnType<typeof createContainersProducer> | undefined;
  let costs: ReturnType<typeof createCostsProducer> | undefined;
  let costsStore: ThreatStore | undefined;
  // Engine registry: which engines each server has and what this SSH user may do with
  // them (capability discovery, health, last success, circuit breaker). Real data only.
  let engines: EngineRegistry | null = null;
  let images: ReturnType<typeof createImageScanProducer> | undefined;
  // Change tracking: differences between successive readings of each server.
  let changeTracker: ChangeTracker | null = null;
  const changeStore = new ChangeStore(db);
  const changesView = (since: number, until: number, hostId: string | null, limit: number) => ({
    changes: mergeChanges(
      changeStore.between(since, until, hostId, limit),
      auditedChanges(audit.between(since, until)).filter((c) => !hostId || c.hostId === hostId),
      limit,
    ),
    trackingSince: changeTracker?.trackingSince() ?? {},
    demo: false,
  });
  const hub = new StateHub({
    provider,
    resources: resourceProvider,
    projectName: env.PROJECT_NAME,
    layoutStore: new LayoutStore(db),
    history,
    statusEvents,
    districts: declarations.districts,
    runbooks: declarations.runbooks,
    fixedLinks: env.DATA_MODE === 'demo' ? (now) => createDemoLinks(now) : undefined,
    resolve:
      env.DATA_MODE === 'real'
        ? (hostname) => lookup(hostname, { all: true }).then((all) => all.map((a) => a.address))
        : undefined,
    threats: () => threatHub?.openFindings() ?? [],
    onTransition: (event) => {
      if (env.DATA_MODE !== 'real') return;
      const sentTo = alerts.notify(event);
      if (sentTo.length > 0) {
        audit.append(
          'alert_sent',
          event.targetId,
          `${event.from ?? '?'} → ${event.to} · ${sentTo.join(', ')}`,
        );
      }
    },
  });
  hub.setConfigErrors(configErrors);
  hub.setResourceConfigErrors(resourceErrors);
  hub.setOtherConfigErrors(declarations.errors);
  hub.start();

  if (env.DATA_MODE === 'real') {
    const threatStore = new ThreatStore(db);
    changeTracker = new ChangeTracker({
      hostIds: () => hub.currentProvider.hosts.map((host) => host.id),
      containers: (hostId) => containers?.snapshot(hostId) ?? null,
      states: () => hub.currentProvider.currentStates(Date.now()),
      baselines: threatStore,
      store: changeStore,
    });
    backups = backupStore(threatStore);
    costsStore = threatStore;
    const sshRunner = (hostId: string) => {
      const fleet = hub.currentProvider;
      const connection = fleet instanceof RealFleet ? fleet.connectionFor(hostId) : undefined;
      return connection?.phase === 'connected' ? connection : undefined;
    };
    const loadResourceConfigs = async () => {
      const loaded = await loadResourcesFile(paths.resourcesFile);
      return new Map(loaded.ok ? loaded.config.resources.map((entry) => [entry.id, entry]) : []);
    };
    const registry = new EngineRegistry({
      hosts: () => hub.currentProvider.hosts,
      runnerFor: sshRunner,
      store: threatStore,
      audit,
      log: (message) => console.warn(message),
    });
    engines = registry;
    const trivyOf = (hostId: string) =>
      registry.server(hostId)?.engines.find((e) => e.engineId === 'trivy');
    threatHub = new ThreatHub({
      store: threatStore,
      producers: [
        // Container image vulnerabilities, where the registry found Trivy (off by default;
        // switched on in Settings → Engines).
        (images = createImageScanProducer({
          hosts: () => hub.currentProvider.hosts,
          runnerFor: sshRunner,
          snapshot: (hostId) => containers?.snapshot(hostId) ?? null,
          canScan: (hostId) => registry.has(hostId, 'image.scan'),
          viaSudo: (hostId) => registry.viaSudo(hostId, 'trivy'),
          imageSource: (hostId) =>
            registry
              .server(hostId)
              ?.engines.some((e) => e.engineId === 'docker' && e.status === 'active')
              ? 'docker'
              : 'podman',
          trivyVersion: (hostId) => trivyOf(hostId)?.version ?? null,
          store: threatStore,
          enabled: () => threatStore.getJson<boolean>('images:enabled') === true,
          log: (message) => console.warn(message),
        })),
        (costs = createCostsProducer({
          enabled: () => threatStore.getJson<boolean>('costs:enabled') === true,
          configs: async () => [...(await loadResourceConfigs()).values()],
          resources: () => hub.currentResources.resources(),
          context: connectorContext,
          cache: threatStore,
        })),
        (containers = createContainersProducer({
          hosts: () => hub.currentProvider.hosts,
          runnerFor: (hostId) => sshRunner(hostId),
        })),
        createPackagesProducer({
          hosts: () => hub.currentProvider.hosts,
          runnerFor: sshRunner,
          cache: threatStore,
          onInstalled: (hostId, installed, now) =>
            changeTracker?.observePackages(hostId, installed.packages, now),
        }),
        createBackupProducer({
          load: () => backups?.load() ?? [],
          hosts: () => hub.currentProvider.hosts,
          resources: () => hub.currentResources.resources(),
          configs: loadResourceConfigs,
          runnerFor: sshRunner,
          context: connectorContext,
        }),
        createExpiryProducer({
          resources: () => hub.currentResources.resources(),
          states: () => hub.currentResources.currentStates(Date.now()),
          configs: loadResourceConfigs,
          cache: threatStore,
          readCertificate: (host, port) => readCertificate(host, port, { timeoutMs: 10_000 }),
        }),
        createDiskForecastProducer({
          hosts: () => hub.currentProvider.hosts,
          states: () => hub.currentProvider.currentStates(Date.now()),
          samples: (hostId, since) => {
            history.writeOpen();
            return history.query(hostId, since);
          },
        }),
      ],
      audit,
      alerts,
      hosts: () => hub.currentProvider.hosts,
      runnerFor: (hostId) => {
        const fleet = hub.currentProvider;
        const connection = fleet instanceof RealFleet ? fleet.connectionFor(hostId) : undefined;
        return connection?.phase === 'connected' ? connection : undefined;
      },
      resources: () => hub.currentResources.resources(),
      resourceConfigs: loadResourceConfigs,
      probes: defaultProbes(connectorContext),
      onChange: (open) => hub.publishThreats(open),
      retentionDays: () => appSettings.load().historyRetentionDays,
      log: (message) => console.warn(message),
    });
    threatHub.start();
  }

  // Backup & Restore (v1.2): reuses the SSH connections, resources.yaml logins, the vault
  // and the alert channels. Real data only; demo mode shows an empty Backup Center.
  const backupListeners = new Set<(event: BackupEvent) => void>();
  const emitBackup = (event: BackupEvent) => {
    for (const listener of backupListeners) {
      try {
        listener(event);
      } catch {
        // a closed browser tab
      }
    }
  };
  const connectionFor = (hostId: string) => {
    const fleet = hub.currentProvider;
    const connection = fleet instanceof RealFleet ? fleet.connectionFor(hostId) : undefined;
    return connection?.phase === 'connected' ? connection : undefined;
  };
  const hostLabel = (hostId: string) =>
    hub.currentProvider.hosts.find((h) => h.id === hostId)?.name ?? hostId;
  const backupResources = async () => {
    const loaded = await loadResourcesFile(paths.resourcesFile);
    return new Map(loaded.ok ? loaded.config.resources.map((entry) => [entry.id, entry]) : []);
  };
  const destinationDeps: DestinationDeps = {
    context: connectorContext,
    s3Config: async (id) => {
      const config = (await backupResources()).get(id);
      return config?.kind === 's3' ? config : undefined;
    },
    connection: connectionFor,
    hostLabel,
  };
  engines?.start();
  changeTracker?.start();

  // Container operations (start, stop, restart, pause, logs, inspect) over the SSH
  // connection, each one audited and verified. Real data only.
  const containerService =
    env.DATA_MODE === 'real'
      ? new ContainerService({
          runnerFor: connectionFor,
          hostName: (hostId) =>
            hub.currentProvider.hosts.find((h) => h.id === hostId)?.name ?? null,
          audit,
          onChanged: () => void threatHub?.runProducer('containers'),
        })
      : null;

  const backupStoreDb = env.DATA_MODE === 'real' ? new BackupStore(db) : null;
  const backupEngine = backupStoreDb
    ? new BackupEngine({
        store: backupStoreDb,
        vault,
        audit,
        notifier: {
          send: (level, title, body, details) => alerts.notifyBackup(level, title, body, details),
        },
        appVersion: packageJson.version,
        stagingDir: join(paths.dataDir, 'backup-staging'),
        context: connectorContext,
        resources: backupResources,
        connection: connectionFor,
        hostLabel,
        hostExists: (hostId) => hub.currentProvider.hosts.some((h) => h.id === hostId),
        emit: emitBackup,
        log: (message) => console.warn(message),
      })
    : null;
  if (backupEngine) await backupEngine.start();

  let lastResourcesMtime = existsSync(paths.resourcesFile)
    ? statSync(paths.resourcesFile).mtimeMs
    : 0;
  const reloadResources = async () => {
    if (env.DATA_MODE !== 'real') return;
    lastResourcesMtime = existsSync(paths.resourcesFile)
      ? statSync(paths.resourcesFile).mtimeMs
      : 0;
    const loaded = await loadResourcesFile(paths.resourcesFile);
    if (loaded.ok) {
      const built = buildResources(
        loaded.config,
        new Set(hub.currentProvider.hosts.map((host) => host.id)),
      );
      hub.replaceResources(built.provider);
      hub.setResourceConfigErrors([...loaded.skipped, ...built.errors]);
    } else {
      hub.setResourceConfigErrors(loaded.errors); // keep the last valid resources running
    }
  };
  if (env.DATA_MODE === 'real') {
    // districts.yaml and runbooks.yaml reload live too (runbooks in demo mode as well).
    const reloadDeclarations = async () => {
      const next = await loadDeclarations();
      hub.replaceDeclarations({ districts: next.districts, runbooks: next.runbooks });
      hub.setOtherConfigErrors(next.errors);
    };
    for (const file of [paths.districtsFile, paths.runbooksFile]) {
      watchFile(file, { interval: HOSTS_FILE_POLL_MS }, () => void reloadDeclarations());
    }
    watchFile(paths.resourcesFile, { interval: HOSTS_FILE_POLL_MS }, (current) => {
      if (current.mtimeMs !== lastResourcesMtime) void reloadResources();
    });
  }

  // Live reload: editing hosts.yaml swaps the fleet without a restart.
  // `lastLoadedMtime` lets the app's own writes (add/import) reload at once
  // without the file watcher reloading the same content a second time.
  let lastLoadedMtime = existsSync(paths.hostsFile) ? statSync(paths.hostsFile).mtimeMs : 0;
  const reloadHosts = async () => {
    if (env.DATA_MODE !== 'real') return;
    lastLoadedMtime = existsSync(paths.hostsFile) ? statSync(paths.hostsFile).mtimeMs : 0;
    const loaded = await loadHostsFile(paths.hostsFile);
    if (loaded.ok) {
      hub.replaceProvider(createRealFleet(loaded.config));
      hub.setConfigErrors([]);
    } else {
      hub.setConfigErrors(loaded.errors); // keep the last valid fleet running
    }
  };
  if (env.DATA_MODE === 'real') {
    watchFile(paths.hostsFile, { interval: HOSTS_FILE_POLL_MS }, (current) => {
      if (current.mtimeMs !== lastLoadedMtime) void reloadHosts();
    });
  }

  // AI agents: MCP clients (Claude Code...) and ACP agents (Codex, Gemini...)
  // share these tools, so every command they run waits for the user's approval.
  const realFleet = () => (hub.currentProvider instanceof RealFleet ? hub.currentProvider : null);
  // The Doctor for one server or resource (AI tools; the HTTP routes have their own wiring).
  const doctorFor = async (id: string): Promise<DoctorReport | null> => {
    const host = hub.currentProvider.hosts.find((h) => h.id === id);
    if (host) {
      return diagnoseHost(host, {
        test: () =>
          testConnection(host, {
            loadKnownHosts: () => readKnownHostsFiles(paths.knownHostsFiles),
            buildAuth: (target) =>
              buildAuthOptions(target.auth, {
                env: process.env,
                platform: process.platform,
                homeDir,
                sshDir: paths.sshDir,
              }),
          }),
      });
    }
    const resource = hub.currentResources.resources().find((r) => r.id === id || r.sourceId === id);
    if (!resource) return null;
    const loaded = await loadResourcesFile(paths.resourcesFile);
    const config = loaded.ok
      ? loaded.config.resources.find((r) => r.id === resource.sourceId)
      : undefined;
    if (!config) return null;
    return diagnoseResource(config, {
      test: async (candidate) => {
        const result = await testResource(candidate, {}, connectorContext);
        return {
          ok: result.ok,
          error: result.error ?? result.found.find((f) => !f.ok)?.error ?? null,
        };
      },
    });
  };
  const fleetAccess: FleetAccess = {
    threats: () => threatHub?.view() ?? { findings: [], coverage: [], upcoming: [], demo: true },
    hosts: () => hub.currentProvider.hosts,
    states: () => hub.currentProvider.currentStates(Date.now()),
    isConnected: (hostId) => realFleet()?.connectionFor(hostId)?.phase === 'connected',
    exec: (hostId, command, timeoutMs, stdin = '') => {
      const connection = realFleet()?.connectionFor(hostId);
      if (!connection) return Promise.reject(new Error('not connected'));
      return connection.exec(command, stdin, timeoutMs);
    },
    resources: () => hub.currentResources.resources(),
    resourceStates: () => hub.currentResources.currentStates(Date.now()),
    demoMode: () => realFleet() === null,
    links: () => hub.currentLinks,
    districts: () => hub.currentDistricts,
    runbooks: () => hub.currentRunbooks,
    diagnose: (id) => doctorFor(id),
    containers: (hostId) => containers?.snapshot(hostId) ?? null,
    engines: engines ? () => engines.view() : undefined,
    imageScan: (hostId, imageId) => images?.scan(hostId, imageId) ?? null,
    imageScanning: () => costsStore?.getJson<boolean>('images:enabled') === true,
    changes: env.DATA_MODE === 'real' ? changesView : undefined,
    containerAction: containerService
      ? (hostId, container, action, by) => containerService.perform(hostId, container, action, by)
      : undefined,
  };
  const gate = new ApprovalGate();
  const fleetTools = new FleetTools({ fleet: fleetAccess, gate, audit });
  const mcpName = projectSlug(env.PROJECT_NAME);
  const agentHub = new AgentHub({
    gate,
    tools: fleetTools,
    agents: agentChoices(AGENT_DEFINITIONS, process.env),
    bridge: new AcpBridge({
      definitions: AGENT_DEFINITIONS,
      mcp: {
        name: mcpName,
        url: `http://127.0.0.1:${env.SERVER_PORT}${MCP_PATH}`,
        token: sessionToken,
      },
      workspaceDir: join(paths.dataDir, 'agent-workspace'),
      appName: env.PROJECT_NAME,
      version: packageJson.version,
      audit,
    }),
  });

  // "Is there a newer version?": one anonymous request to GitHub a day, off with a switch.
  const updates = new UpdateChecker({
    currentVersion: packageJson.version,
    install: detectInstall(runningInContainer()),
    enabled: () => appSettings.load().checkForUpdates,
    // Tests never reach out to GitHub.
    lockedOff: updateCheckLockedOff(process.env) || Boolean(process.env.VITEST),
  });

  const app = await createApp({
    projectName: env.PROJECT_NAME,
    version: packageJson.version,
    sessionToken,
    port: env.SERVER_PORT,
    allowedOrigins: buildAllowedOrigins([env.SERVER_PORT, env.WEB_PORT]),
    programPaths: [MCP_PATH],
    // In the bundled build this file lives in apps/server/dist/.
    webDistDir: devMode ? undefined : fileURLToPath(new URL('../../web/dist', import.meta.url)),
    logger: { level: env.LOG_LEVEL, transport: devMode ? { target: 'pino-pretty' } : undefined },
    describe: () => ({
      dataMode: env.DATA_MODE,
      // The connect dialogs warn about "localhost" only when it means the container.
      inContainer: runningInContainer(),
      // In Docker the real path is inside the container; compose provides the host-side hint.
      ...(env.DATA_MODE === 'real'
        ? { hostsFile: process.env.HOSTS_FILE_HINT ?? paths.hostsFile }
        : {}),
    }),
    registerRoutes: async (instance) => {
      await registerStateSocket(instance, hub);
      registerUpdateRoutes(instance, {
        updates,
        setEnabled: (enabled) => {
          appSettings.save({ ...appSettings.load(), checkForUpdates: enabled });
          audit.append('settings_changed', null, `update check ${enabled ? 'on' : 'off'}`);
        },
      });
      registerMcpEndpoint(instance, {
        tools: fleetTools,
        serverName: mcpName,
        appName: env.PROJECT_NAME,
        version: packageJson.version,
      });
      await registerAgentRoutes(instance, {
        hub: agentHub,
        mcp: { name: mcpName, port: env.SERVER_PORT, token: sessionToken },
      });
      await registerTerminalSocket(instance, {
        audit,
        resolve: (hostId) => {
          const current = hub.currentProvider;
          if (!(current instanceof RealFleet)) {
            return {
              kind: 'unavailable',
              message: 'Demo data: there is no real host to open a terminal on.',
            };
          }
          const connection = current.connectionFor(hostId);
          return connection
            ? { kind: 'connection', connection }
            : { kind: 'unavailable', message: `Unknown host "${hostId}".` };
        },
      });
      registerConnectRoutes(instance, {
        sshDir: paths.sshDir,
        knownHostsFile: paths.knownHostsFiles[0] ?? 'known_hosts',
        loadKnownHosts: () => readKnownHostsFiles(paths.knownHostsFiles),
        agentSocket: defaultAgentSocket(process.env, process.platform),
        keyBaseName: `${projectSlug(env.PROJECT_NAME)}_ed25519`,
        keyComment: `${projectSlug(env.PROJECT_NAME)}@${hostname()}`,
        defaultUser: userInfo().username,
        audit,
      });
      registerApiRoutes(instance, {
        audit,
        defaultUser: userInfo().username,
        demoMode: env.DATA_MODE === 'demo',
        addHost: async (host) => {
          const saved = await addHostToFile(paths.hostsFile, host);
          await reloadHosts(); // the new tower appears immediately
          return saved;
        },
        testConnection: (host) =>
          testConnection(host, {
            loadKnownHosts: () => readKnownHostsFiles(paths.knownHostsFiles),
            buildAuth: (target) =>
              buildAuthOptions(target.auth, {
                env: process.env,
                platform: process.platform,
                homeDir,
                sshDir: paths.sshDir,
              }),
          }),
        importSshConfig: () =>
          importSshConfig({
            sshConfigFile: paths.sshConfigFile,
            hostsFile: paths.hostsFile,
            defaultUser: userInfo().username,
          }),
      });
      registerRunbookRoutes(instance, {
        audit,
        demoMode: env.DATA_MODE === 'demo',
        hosts: () => hub.currentProvider.hosts,
        runbooks: () => hub.currentRunbooks,
        runner: {
          isConnected: (hostId) => fleetAccess.isConnected(hostId),
          exec: (hostId, command, timeoutMs) => fleetAccess.exec(hostId, command, timeoutMs),
        },
      });
      const hostTest = (host: Host) =>
        testConnection(host, {
          loadKnownHosts: () => readKnownHostsFiles(paths.knownHostsFiles),
          buildAuth: (target) =>
            buildAuthOptions(target.auth, {
              env: process.env,
              platform: process.platform,
              homeDir,
              sshDir: paths.sshDir,
            }),
        });
      registerDoctorRoutes(instance, {
        audit,
        demoMode: env.DATA_MODE === 'demo',
        resourcesFile: paths.resourcesFile,
        context: connectorContext,
        hosts: () => hub.currentProvider.hosts,
        testHost: hostTest,
        entryIdOf: (id) =>
          hub.currentResources.resources().find((r) => r.id === id || r.sourceId === id)
            ?.sourceId ?? null,
        reload: reloadResources,
        troubles: () => {
          const now = Date.now();
          const hosts = hub.currentProvider.hosts;
          const resources = hub.currentResources.resources();
          return [
            ...hub.currentProvider.currentStates(now).map((s) => ({
              id: s.hostId,
              name: hosts.find((h) => h.id === s.hostId)?.name ?? s.hostId,
              kind: 'server',
              status: s.stale ? 'stale' : s.status,
              hint: s.hint ?? null,
              reason: s.statusReason,
            })),
            ...hub.currentResources.currentStates(now).map((s) => ({
              id: s.resourceId,
              name: resources.find((r) => r.id === s.resourceId)?.name ?? s.resourceId,
              kind: resources.find((r) => r.id === s.resourceId)?.engine ?? 'resource',
              status: s.stale ? 'stale' : s.status,
              hint: s.hint ?? null,
              reason: s.statusReason,
            })),
          ].filter((t) => t.status !== 'online');
        },
        environment: async () => {
          const socket = defaultAgentSocket(process.env, process.platform);
          const agentSocket = socket && existsSync(socket) ? socket : null;
          const keys = agentSocket
            ? await listLocalKeys({ sshDir: paths.sshDir, agentSocket })
            : [];
          const hosts = hub.currentProvider.hosts;
          return {
            platform: process.platform,
            nodeVersion: process.version,
            dataDir: paths.dataDir,
            inContainer: runningInContainer(),
            agentSocket,
            agentKeyCount: agentSocket ? keys.filter((k) => k.source === 'agent').length : null,
            knownHostsFile: paths.knownHostsFiles[0] ?? '',
            hostCount: env.DATA_MODE === 'real' ? hosts.length : 0,
            configErrors: [],
            localhostTargets: [
              ...hosts.filter((h) => /^(localhost|127\.|::1)/.test(h.address)).map((h) => h.name),
              ...hub.currentResources
                .resources()
                .filter((r) => /(^|\/\/|@)(localhost|127\.0\.0\.1)/.test(r.target))
                .map((r) => r.name),
            ],
          };
        },
      });
      registerExploreRoutes(instance, {
        hub: exploreHub,
        audit,
        resourcesFile: paths.resourcesFile,
        demoMode: env.DATA_MODE === 'demo',
      });
      registerResourceRoutes(instance, {
        audit,
        secrets: vault,
        demoMode: env.DATA_MODE === 'demo',
        resourcesFile: paths.resourcesFile,
        context: connectorContext,
        hostIds: () => new Set(hub.currentProvider.hosts.map((host) => host.id)),
        reload: reloadResources, // the new building appears at once
      });
      registerAlertRoutes(instance, { center: alerts, audit, demoMode: env.DATA_MODE === 'demo' });
      registerContainerRoutes(instance, { service: containerService });
      registerChangeRoutes(instance, {
        changes: env.DATA_MODE === 'real' ? changesView : null,
      });
      registerScanRoutes(instance, {
        scans:
          images && costsStore
            ? {
                scan: (hostId, imageId) => images?.scan(hostId, imageId) ?? null,
                enabled: () => costsStore?.getJson<boolean>('images:enabled') === true,
                setEnabled: (enabled) => costsStore?.setJson('images:enabled', enabled, Date.now()),
                runNow: () => void threatHub?.runProducer('images'),
              }
            : null,
        containers: (hostId) => containers?.snapshot(hostId) ?? null,
        audit,
      });
      registerEngineRoutes(instance, {
        registry: engines,
        hosts: () => hub.currentProvider.hosts,
      });
      registerBackupRoutes(instance, {
        engine: backupEngine,
        store: backupStoreDb,
        vault,
        demoMode: env.DATA_MODE === 'demo',
        context: connectorContext,
        destinationDeps,
        resources: backupResources,
        hosts: () =>
          hub.currentProvider.hosts.map((h) => ({
            id: h.id,
            name: h.name,
            connected: Boolean(connectionFor(h.id)),
          })),
        defaultLocalDir: join(paths.dataDir, 'backup-storage'),
        subscribe: (listener) => {
          backupListeners.add(listener);
          return () => backupListeners.delete(listener);
        },
      });
      registerThreatRoutes(instance, {
        hub: threatHub,
        backups,
        audit,
        containers: (hostId) => containers?.snapshot(hostId) ?? null,
        costs:
          costs && costsStore
            ? {
                enabled: () => costsStore?.getJson<boolean>('costs:enabled') === true,
                setEnabled: async (enabled) => {
                  costsStore?.setJson('costs:enabled', enabled, Date.now());
                  if (enabled) await threatHub?.runProducer('costs');
                },
                reports: () => costs?.reports() ?? [],
                accounts: async () => {
                  const loaded = await loadResourcesFile(paths.resourcesFile);
                  return costAccounts(loaded.ok ? loaded.config.resources : []).map(
                    (c) => c.name ?? c.id,
                  );
                },
              }
            : undefined,
        searchLogs: threatHub
          ? (search) =>
              searchLogs(search, hub.currentProvider.hosts, (hostId) => {
                const fleet = hub.currentProvider;
                const connection =
                  fleet instanceof RealFleet ? fleet.connectionFor(hostId) : undefined;
                return connection?.phase === 'connected' ? connection : undefined;
              })
          : undefined,
        incident: (since, until, targetId) =>
          buildIncidentTimeline({
            since,
            until,
            targetId,
            statuses: statusEvents?.between(since, until) ?? [],
            findings: threatHub?.between(since, until) ?? [],
            audit: audit.between(since, until),
            changes: changeStore.between(since, until, targetId, 1000),
          }),
        fixes: threatHub
          ? {
              optionsFor: (findingId) => {
                const finding = threatHub?.view().findings.find((f) => f.id === findingId);
                if (!finding) return [];
                const isHost = hub.currentProvider.hosts.some((h) => h.id === finding.targetId);
                const resource = hub.currentResources
                  .resources()
                  .find((r) => r.id === finding.targetId);
                return fixesFor(
                  finding,
                  isHost,
                  resource?.kind === 's3' && resource.id !== resource.sourceId,
                );
              },
              apply: async (findingId, fixId) => {
                const finding = threatHub?.view().findings.find((f) => f.id === findingId);
                if (!finding || !threatHub) return null;
                const host = hub.currentProvider.hosts.find((h) => h.id === finding.targetId);
                const resource = hub.currentResources
                  .resources()
                  .find((r) => r.id === finding.targetId);
                const option = fixesFor(finding, Boolean(host), resource?.kind === 's3').find(
                  (o) => o.id === fixId,
                );
                if (!option) return null;
                const configs = await (async () => {
                  const loaded = await loadResourcesFile(paths.resourcesFile);
                  return loaded.ok ? loaded.config.resources : [];
                })();
                const config = resource
                  ? configs.find((c) => c.id === resource.sourceId)
                  : undefined;
                const outcome = await applyFix(
                  option,
                  {
                    hostId: host?.id,
                    bucket:
                      resource && config?.kind === 's3'
                        ? { config, name: resource.name }
                        : undefined,
                  },
                  {
                    context: connectorContext,
                    exec: async (hostId, script) => {
                      const fleet = hub.currentProvider;
                      const connection =
                        fleet instanceof RealFleet ? fleet.connectionFor(hostId) : undefined;
                      if (!connection || connection.phase !== 'connected') {
                        return {
                          stdout: '',
                          stderr: 'the server is not connected',
                          exitCode: null,
                        };
                      }
                      return connection.exec('sh -s', script, 30_000);
                    },
                  },
                );
                audit.append(
                  'threat_fixed',
                  finding.targetId,
                  `${option.label}: ${outcome.ok ? 'done' : 'failed'} (${finding.title})`,
                );
                // Look again right away, so the city shows the result.
                if (host) await threatHub.sweepHost(host);
                else await threatHub.checkExposure();
                return outcome;
              },
            }
          : undefined,
      });
      registerManageRoutes(instance, {
        audit,
        replayOldest: () => (env.DATA_MODE === 'demo' ? null : history.oldest()),
        replayFrame: (at) => {
          const hostIds = hub.currentProvider.hosts.map((host) => host.id);
          const resourceIds = hub.currentResources.resources().map((resource) => resource.id);
          // Demo data has no recorded past: its replay is generated (and labelled DEMO DATA).
          if (env.DATA_MODE === 'demo' || !statusEvents) {
            return createDemoReplayFrame(hostIds, resourceIds, at, Date.now());
          }
          history.writeOpen();
          const samples = history.frameAt(at);
          const statuses = statusEvents.statusAt(at);
          const hosts: ReplayFrame['hosts'] = {};
          for (const id of hostIds) {
            const sample = samples.get(id);
            const status = statuses.get(id);
            if (!sample && !status) continue; // not measured then: shown as unknown
            hosts[id] = {
              status: status?.status ?? 'online',
              reason: status?.reason ?? null,
              cpuPercent: sample?.cpuPercent ?? null,
              memoryPercent: sample?.memoryPercent ?? null,
              maxDiskPercent: sample?.maxDiskPercent ?? null,
              networkBytesPerSec: sample?.networkBytesPerSec ?? null,
              loadOne: sample?.loadOne ?? null,
            };
          }
          const resources: ReplayFrame['resources'] = {};
          for (const id of resourceIds) {
            const status = statuses.get(id);
            if (status) resources[id] = status;
          }
          return { at, hosts, resources };
        },
        demoMode: env.DATA_MODE === 'demo',
        hostsFile: env.DATA_MODE === 'real' ? paths.hostsFile : undefined,
        knownTargets: () =>
          new Set([
            ...hub.currentProvider.hosts.map((host) => host.id),
            ...hub.currentResources.resources().map((resource) => resource.id),
          ]),
        samples: (targetId, since) => {
          history.writeOpen(); // include the bucket still being filled
          return history.query(targetId, since);
        },
        incidents: (targetId, since, until) =>
          statusEvents
            ? statusEvents.incidents(targetId, since, until)
            : createDemoHistory(
                [...hub.currentProvider.hosts.map((host) => host.id)],
                targetId,
                until,
                Math.ceil((until - since) / DAY_MS),
              ).incidents,
        loadSettings: () => appSettings.load(),
        saveSettings: (settings) => {
          const saved = appSettings.save(settings);
          pruneHistory();
          return saved;
        },
        currentThresholds: () => hub.currentProvider.thresholds,
        setThresholds: async (thresholds) => {
          const saved = await setFileThresholds(paths.hostsFile, thresholds);
          await reloadHosts();
          return saved;
        },
        editHost: async (id, patch) => {
          await editHostInFile(paths.hostsFile, id, patch);
          await reloadHosts(); // the new name, district or thresholds show at once
        },
        removeHost: async (id) => {
          await removeHostFromFile(paths.hostsFile, id);
          await reloadHosts();
        },
      });
    },
  });

  await app.listen({ host: env.HOST, port: env.SERVER_PORT });
  const sqlite = sqliteDriver();
  if (sqlite.nativeError) {
    app.log.warn(
      `better-sqlite3 could not load (${sqlite.nativeError}); using the SQLite built into Node.js`,
    );
  }
  audit.append('server_started', null, `${provider.dataMode} mode, ${provider.hosts.length} hosts`);
  updates.start();

  return {
    paths,
    hostCount: provider.hosts.length,
    configErrors,
    resourceErrors,
    async stop() {
      clearInterval(pruneTimer);
      updates.stop();
      unwatchFile(paths.hostsFile);
      unwatchFile(paths.resourcesFile);
      unwatchFile(paths.districtsFile);
      unwatchFile(paths.runbooksFile);
      agentHub.close();
      threatHub?.stop();
      engines?.stop();
      changeTracker?.stop();
      backupEngine?.stop();
      await exploreHub.close();
      hub.stop();
      await app.close();
      audit.append('server_stopped');
      db.close();
    },
  };
}
