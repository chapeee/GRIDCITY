import { create } from 'zustand';
import { readStoredJson, writeStoredJson } from './browser-storage';

const LITE_MODE_KEY = 'preferences:lite-mode';
const SHOW_MISSING_ENGINES_KEY = 'preferences:show-missing-engines';
const INTRO_SEEN_KEY = 'preferences:intro-seen';
const NOTIFICATIONS_KEY = 'preferences:desktop-notifications';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export type BackupTab =
  'dashboard' | 'discover' | 'jobs' | 'history' | 'destinations' | 'restore' | 'notifications';

/** A short message shown at the bottom of the screen. */
export interface Notice {
  id: number;
  text: string;
}

/**
 * UI-only state: what the user is looking at and their display preferences.
 * Fleet data lives in the fleet store; nothing here describes host health.
 */
interface UiStore {
  focusedHostId: string | null;
  paletteOpen: boolean;
  /** Lite mode: no post-processing, no particles. Remembered per browser. */
  liteMode: boolean;
  /** Engines panel: also list engines that are not installed (Settings → Engines). */
  showMissingEngines: boolean;
  setShowMissingEngines(show: boolean): void;
  perfOverlayVisible: boolean;
  tuningPanelVisible: boolean;
  /** Set once the slow-frame suggestion was shown, so it never nags twice. */
  liteSuggestionShown: boolean;
  liteSuggestionVisible: boolean;
  notice: Notice | null;
  /** The browser dropped the WebGL context: the city on screen is no longer live. */
  renderingLost: boolean;
  /** The terminal ("jack in") and where its transition is. Null when in the city. */
  terminal: TerminalSession | null;
  /** Ambient mode: the camera tours hosts that need attention (second monitor). */
  ambientMode: boolean;
  /** The entrance sequence is playing. Auto-skipped after the first visit. */
  introPlaying: boolean;
  auditLogOpen: boolean;
  addHostOpen: boolean;
  /** The AI agent panel (approvals still pop up when it is closed). */
  agentPanelOpen: boolean;
  /** History panel: undefined = closed, null = whole fleet, otherwise one host or resource. */
  historyTarget: string | null | undefined;
  settingsOpen: boolean;
  /** The Security panel (attacks and exposures). */
  securityOpen: boolean;
  /** The building the Security panel shows, or null for every server and resource. */
  securityTarget: string | null;
  /** The Upcoming panel (expiry dates, disk forecasts, backups). */
  upcomingOpen: boolean;
  /** Log search across servers. */
  logsOpen: boolean;
  /** The engine registry panel. */
  enginesOpen: boolean;
  /** The Changes panel: undefined closed, null every server, or one server id. */
  changesTarget: string | null | undefined;
  /** One container: details, logs and actions (null: closed). */
  containerTarget: { hostId: string; name: string } | null;
  /** Cloud costs. */
  costsOpen: boolean;
  /** The Backup Center (full screen): null = closed, otherwise the tab. */
  backupTab: BackupTab | null;
  /** The incident timeline: what happened around a moment (optionally for one building). */
  incident: { at: number; targetId: string | null } | null;
  /** The host being edited (rename, district, thresholds), or null. */
  editHostId: string | null;
  /** "Connect a database or bucket" dialog. */
  connectResourceOpen: boolean;
  /** The resources.yaml entry being edited (a resource's sourceId), or null. */
  editResourceId: string | null;
  /** A district framed by the camera, with its own HUD (null: none). */
  focusedDistrict: string | null;
  /** The runbook panel: closed (null) or open, preselecting these hosts. */
  runbookPanel: { hostIds: string[]; runbookId: string | null } | null;
  /** The Manage view: a resources.yaml entry (and for storage, the bucket to open), or null. */
  manageTarget: { id: string; bucket?: string } | null;
  /** Desktop notifications when something goes offline, degraded or recovers. */
  notificationsEnabled: boolean;
  /** The Doctor panel: undefined = closed, null = check everything, otherwise one host or resource. */
  doctorTarget: string | null | undefined;

  focusHost(hostId: string | null): void;
  /** A short highlight on a building ("Show building"), so it is obvious which one is meant. */
  highlight: { id: string; at: number } | null;
  showBuilding(id: string): void;
  setPaletteOpen(open: boolean): void;
  setLiteMode(enabled: boolean): void;
  togglePerfOverlay(): void;
  toggleTuningPanel(): void;
  suggestLiteMode(): void;
  dismissLiteSuggestion(): void;
  showNotice(text: string): void;
  clearNotice(id: number): void;
  setRenderingLost(lost: boolean): void;
  /** Starts the dive into a host (the camera and overlay react to the phase). */
  startJackIn(hostId: string): void;
  setTerminalPhase(phase: TerminalPhase): void;
  /** Starts the reverse transition back to the city. */
  exitTerminal(): void;
  closeTerminal(): void;
  setAmbientMode(enabled: boolean): void;
  /** Focus chosen by ambient mode (does not turn ambient mode off, unlike focusHost). */
  ambientFocus(hostId: string | null): void;
  startIntro(): void;
  endIntro(): void;
  setAuditLogOpen(open: boolean): void;
  setAddHostOpen(open: boolean): void;
  setAgentPanelOpen(open: boolean): void;
  /** A request for the AI agent from a "Solve now" button, waiting until an agent is ready. */
  agentRequest: { title: string; text: string } | null;
  /** Opens the agent panel with a request; it is sent as soon as an agent is ready. */
  askAgent(request: { title: string; text: string }): void;
  clearAgentRequest(): void;
  openHistory(target: string | null | undefined): void;
  setSettingsOpen(open: boolean): void;
  /** Opens Security for one building (targetId) or for the whole city (null, the default). */
  setSecurityOpen(open: boolean, targetId?: string | null): void;
  setUpcomingOpen(open: boolean): void;
  setLogsOpen(open: boolean): void;
  openContainer(target: { hostId: string; name: string } | null): void;
  setEnginesOpen(open: boolean): void;
  openChanges(target: string | null | undefined): void;
  setCostsOpen(open: boolean): void;
  openBackups(tab: BackupTab | null): void;
  openIncident(incident: { at: number; targetId: string | null } | null): void;
  setEditHostId(hostId: string | null): void;
  setConnectResourceOpen(open: boolean): void;
  setEditResourceId(sourceId: string | null): void;
  focusDistrict(name: string | null): void;
  openRunbooks(hostIds?: string[], runbookId?: string | null): void;
  closeRunbooks(): void;
  openManage(target: { id: string; bucket?: string }): void;
  closeManage(): void;
  setNotificationsEnabled(enabled: boolean): void;
  openDoctor(target: string | null | undefined): void;
}

/**
 * diving: camera plunges into the tower; open: terminal on screen (3D paused);
 * surfacing: reverse transition back to the focused tower.
 */
export type TerminalPhase = 'diving' | 'open' | 'surfacing';

export interface TerminalSession {
  hostId: string;
  phase: TerminalPhase;
}

let nextNoticeId = 1;

/**
 * The panels that dock on the right share one place on screen. Opening one
 * closes the others: two stacked there hide each other, and Esc would close
 * the hidden one first.
 */
const SIDE_PANELS_CLOSED = {
  securityOpen: false,
  securityTarget: null,
  upcomingOpen: false,
  logsOpen: false,
  containerTarget: null,
  enginesOpen: false,
  changesTarget: undefined,
  costsOpen: false,
  auditLogOpen: false,
  settingsOpen: false,
  historyTarget: undefined,
  doctorTarget: undefined,
  incident: null,
  paletteOpen: false,
} as const;

export const useUiStore = create<UiStore>()((set, get) => ({
  focusedHostId: null,
  paletteOpen: false,
  liteMode: readStoredJson(LITE_MODE_KEY, false),
  showMissingEngines: readStoredJson(SHOW_MISSING_ENGINES_KEY, false),
  setShowMissingEngines: (show) => {
    writeStoredJson(SHOW_MISSING_ENGINES_KEY, show);
    set({ showMissingEngines: show });
  },
  perfOverlayVisible: import.meta.env.DEV,
  tuningPanelVisible: false,
  liteSuggestionShown: false,
  liteSuggestionVisible: false,
  notice: null,
  renderingLost: false,
  terminal: null,
  ambientMode: false,
  introPlaying: !readStoredJson(INTRO_SEEN_KEY, false) && !prefersReducedMotion(),
  auditLogOpen: false,
  addHostOpen: false,
  agentPanelOpen: false,
  historyTarget: undefined,
  settingsOpen: false,
  securityOpen: false,
  securityTarget: null,
  upcomingOpen: false,
  logsOpen: false,
  containerTarget: null,
  enginesOpen: false,
  changesTarget: undefined,
  costsOpen: false,
  backupTab: null,
  incident: null,
  editHostId: null,
  connectResourceOpen: false,
  editResourceId: null,
  focusedDistrict: null,
  runbookPanel: null,
  manageTarget: null,
  notificationsEnabled: readStoredJson(NOTIFICATIONS_KEY, false),
  doctorTarget: undefined,

  // Any manual navigation takes the camera back from ambient mode.
  focusHost: (hostId) => set({ focusedHostId: hostId, ambientMode: false, focusedDistrict: null }),
  highlight: null,
  showBuilding: (id) =>
    set({
      focusedHostId: id,
      ambientMode: false,
      focusedDistrict: null,
      highlight: { id, at: performance.now() },
    }),
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  setLiteMode: (enabled) => {
    writeStoredJson(LITE_MODE_KEY, enabled);
    set({ liteMode: enabled, liteSuggestionVisible: false });
  },
  togglePerfOverlay: () => set((s) => ({ perfOverlayVisible: !s.perfOverlayVisible })),
  toggleTuningPanel: () => set((s) => ({ tuningPanelVisible: !s.tuningPanelVisible })),
  suggestLiteMode: () => {
    if (get().liteSuggestionShown || get().liteMode) return;
    set({ liteSuggestionShown: true, liteSuggestionVisible: true });
  },
  dismissLiteSuggestion: () => set({ liteSuggestionVisible: false }),
  showNotice: (text) => set({ notice: { id: nextNoticeId++, text } }),
  clearNotice: (id) => set((s) => (s.notice?.id === id ? { notice: null } : s)),
  setRenderingLost: (lost) => set({ renderingLost: lost }),
  startJackIn: (hostId) =>
    set({ focusedHostId: hostId, paletteOpen: false, terminal: { hostId, phase: 'diving' } }),
  setTerminalPhase: (phase) =>
    set((s) => (s.terminal ? { terminal: { ...s.terminal, phase } } : s)),
  exitTerminal: () =>
    set((s) => (s.terminal ? { terminal: { ...s.terminal, phase: 'surfacing' } } : s)),
  closeTerminal: () => set({ terminal: null }),
  setAmbientMode: (enabled) => set({ ambientMode: enabled, focusedHostId: null }),
  ambientFocus: (hostId) => set({ focusedHostId: hostId }),
  startIntro: () => set({ introPlaying: true, focusedHostId: null, ambientMode: false }),
  endIntro: () => {
    writeStoredJson(INTRO_SEEN_KEY, true);
    set({ introPlaying: false });
  },
  setAuditLogOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, auditLogOpen: true } : { auditLogOpen: false }),
  setAddHostOpen: (open) => set({ addHostOpen: open, paletteOpen: false }),
  setAgentPanelOpen: (open) => set({ agentPanelOpen: open, paletteOpen: false }),
  agentRequest: null,
  askAgent: (request) => set({ agentRequest: request, agentPanelOpen: true, paletteOpen: false }),
  clearAgentRequest: () => set({ agentRequest: null }),
  openHistory: (target) =>
    set(
      target === undefined
        ? { historyTarget: undefined }
        : { ...SIDE_PANELS_CLOSED, historyTarget: target },
    ),
  setSecurityOpen: (open, targetId = null) =>
    set(
      open
        ? { ...SIDE_PANELS_CLOSED, securityOpen: true, securityTarget: targetId }
        : { securityOpen: false, securityTarget: null },
    ),
  setUpcomingOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, upcomingOpen: true } : { upcomingOpen: false }),
  setLogsOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, logsOpen: true } : { logsOpen: false }),
  openContainer: (target) =>
    set(target ? { ...SIDE_PANELS_CLOSED, containerTarget: target } : { containerTarget: null }),
  openChanges: (target) =>
    set(
      target !== undefined
        ? { ...SIDE_PANELS_CLOSED, changesTarget: target }
        : { changesTarget: undefined },
    ),
  setEnginesOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, enginesOpen: true } : { enginesOpen: false }),
  openBackups: (tab) => set({ backupTab: tab, paletteOpen: false }),
  setCostsOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, costsOpen: true } : { costsOpen: false }),
  openIncident: (incident) =>
    set(incident ? { ...SIDE_PANELS_CLOSED, incident } : { incident: null }),
  setSettingsOpen: (open) =>
    set(open ? { ...SIDE_PANELS_CLOSED, settingsOpen: true } : { settingsOpen: false }),
  setEditHostId: (hostId) => set({ editHostId: hostId, paletteOpen: false }),
  setConnectResourceOpen: (open) => set({ connectResourceOpen: open, paletteOpen: false }),
  setEditResourceId: (sourceId) => set({ editResourceId: sourceId, paletteOpen: false }),
  focusDistrict: (name) =>
    set({ focusedDistrict: name, focusedHostId: null, ambientMode: false, paletteOpen: false }),
  openRunbooks: (hostIds = [], runbookId = null) =>
    set({ runbookPanel: { hostIds, runbookId }, paletteOpen: false }),
  closeRunbooks: () => set({ runbookPanel: null }),
  openManage: (target) => set({ manageTarget: target, paletteOpen: false }),
  closeManage: () => set({ manageTarget: null }),
  openDoctor: (target) =>
    set(
      target === undefined
        ? { doctorTarget: undefined }
        : { ...SIDE_PANELS_CLOSED, doctorTarget: target },
    ),
  setNotificationsEnabled: (enabled) => {
    writeStoredJson(NOTIFICATIONS_KEY, enabled);
    set({ notificationsEnabled: enabled });
  },
}));
