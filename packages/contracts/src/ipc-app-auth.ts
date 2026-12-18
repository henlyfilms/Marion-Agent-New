import type { InstallerProviderId, ManagedProviderId, ManagedToolRuntimeId } from "./agent-providers";
import type { AboveAppsSupport } from "./ipc-agent-dock";
import type { AgentModelId, AvatarColor } from "./ipc-agent-identity";
import type { AgentProviderId } from "./ipc-agent-status";
import { integerInRange, isFiniteNumber, isIdentifier } from "./ipc-bounded-values";
import { isDynamicRecord, isString } from "./runtime-values";

export type DesktopPlatform = "darwin" | "win32" | "linux";
export type AppVariant = "production" | "dev" | "preview";
export type HourCycle = "h12" | "h23";

export interface AppInfo {
  name: string;
  version: string;
  platform: DesktopPlatform;
  variant: AppVariant;
  softwareRendering?: boolean;
  hourCycle?: HourCycle;
  aboveAppsSupport?: AboveAppsSupport;
  dynamicIslandUnavailable?: boolean;
}

export const UPDATE_PHASES = [
  "idle",
  "checking",
  "available",
  "downloading",
  "ready",
  "installing",
  "up-to-date",
  "error",
  "unsupported",
] as const;

export type UpdatePhase = (typeof UPDATE_PHASES)[number];

const UPDATE_BUSY_PHASES = ["checking", "downloading", "installing"] as const satisfies readonly UpdatePhase[];

export type UpdateBusyPhase = (typeof UPDATE_BUSY_PHASES)[number];

const UPDATE_ACTIVE_PHASES = [
  "available",
  "downloading",
  "ready",
  "installing",
] as const satisfies readonly UpdatePhase[];

const BUSY_PHASES = new Set<UpdatePhase>(UPDATE_BUSY_PHASES);
const ACTIVE_PHASES = new Set<UpdatePhase>(UPDATE_ACTIVE_PHASES);

export function isUpdateBusyPhase(phase: UpdatePhase): phase is UpdateBusyPhase {
  return BUSY_PHASES.has(phase);
}

export function isUpdateActivePhase(phase: UpdatePhase): boolean {
  return ACTIVE_PHASES.has(phase);
}

export const RELEASE_BUILD_STATES = [
  "queued",
  "building",
  "ready",
  "failed",
  "canceled",
  "superseded",
  "unavailable",
] as const;
export type ReleaseBuildState = (typeof RELEASE_BUILD_STATES)[number];

export interface ReleaseBuildStatus {
  status: ReleaseBuildState;
  runId: string;
  url: string;
  startedAt: string;
  commitTitle: string | null;
  completedAt: string | null;
  etaAt: string | null;
}

export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  availableVersion: string | null;
  progress: number | null;
  checkedAt: string | null;
  message: string | null;
  errorCode: UpdateFailureCode | null;
  managedByHost?: boolean;
  scheduledRestart?: ScheduledUpdateRestart;
  idleRestart?: IdleRestart;
  stagedVersion?: string;
  requiredVersion?: string;
  releaseBuild?: ReleaseBuildStatus;
}

export const IDLE_RESTART_TARGETS = ["relaunch", "update"] as const;
export type IdleRestartTarget = (typeof IDLE_RESTART_TARGETS)[number];

export interface IdleRestart {
  target: IdleRestartTarget;
  waitingFor: string[];
  error?: string;
}

const UPDATE_FAILURE_CODES = ["check_failed", "download_failed", "install_failed"] as const;
export type UpdateFailureCode = (typeof UPDATE_FAILURE_CODES)[number];

export interface UpdatePreference {
  autoDownload: boolean;
  allowRemoteUpdates: boolean;
  autoInstall: boolean;
  autoUpdateProviders: boolean;
}

export type UpdatePreferenceChange = Partial<UpdatePreference>;

export const UPDATE_RESTART_MODES = ["when-idle", "now"] as const;
export type UpdateRestartMode = (typeof UPDATE_RESTART_MODES)[number];

export interface ScheduledUpdateRestart {
  requestedBy: string | null;
  mode: UpdateRestartMode;
  waitingFor: string[];
}

const REMOTE_UPDATES_STATES = ["allowed", "disabled", "managed"] as const;
type RemoteUpdatesState = (typeof REMOTE_UPDATES_STATES)[number];

export interface HostUpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  availableVersion: string | null;
  progress: number | null;
  errorCode: UpdateFailureCode | null;
  remoteUpdates: RemoteUpdatesState;
  autoDownload: boolean;
  autoInstall: boolean;
  restart: ScheduledUpdateRestart | null;
}

export type HostUpdateSettingsChange = Partial<Pick<UpdatePreference, "autoDownload" | "autoInstall">>;

export type ProviderRuntimePhase = "not-downloaded" | "downloading" | "finishing" | "ready" | "download-error";

export interface ProviderRuntimeStatus {
  availableVersion?: string | null;
  phase: ProviderRuntimePhase;
  progress: number | null;
  message: string | null;
  version: string | null;
}

export interface ProviderRuntimeSnapshot {
  revision: number;
  providers: Record<ManagedProviderId, ProviderRuntimeStatus> & InstallerRuntimeStatuses;
  toolRuntimes: Record<ManagedToolRuntimeId, ProviderRuntimeStatus>;
}

type InstallerRuntimeStatuses = { [Provider in InstallerProviderId]?: ProviderRuntimeStatus };

export interface ExportResult {
  saved: boolean;
}

export interface AppSetupState {
  completed: boolean;
  preferredProvider: AgentProviderId | null;
  preferredModel: AgentModelId | null;
}

export interface SaveSetupInput {
  preferredProvider: AgentProviderId;
  preferredModel: AgentModelId | null;
}

export const RENDERER_TIMING_LIMITS = {
  longTasks: 10_000,
  inputs: 100_000,
  inputDelays: 64,
  inputDelayMs: 600_000,
} as const;

export interface RendererTimingReport {
  workspaceReady?: true;
  longTasks: number;
  inputs: number;
  inputDelaysMs: number[];
}

export const LOCAL_OWNER_ID = "owner";

export interface OwnerProfile {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  chatColor: AvatarColor | null;
}

export type MacPermissionId = "screen-recording" | "accessibility";

export const MAC_AUTOMATION_TARGETS = [
  "calendar",
  "contacts",
  "mail",
  "notes",
  "reminders",
  "messages",
  "safari",
] as const;

export type MacAutomationTarget = (typeof MAC_AUTOMATION_TARGETS)[number];

export const MAC_AUTOMATION_STATUSES = ["granted", "denied", "failed"] as const;

export interface MacAutomationResult {
  target: MacAutomationTarget;
  status: (typeof MAC_AUTOMATION_STATUSES)[number];
}

export const MAC_ACCESS_ITEMS = ["microphone", "accessibility", "screen-recording", ...MAC_AUTOMATION_TARGETS] as const;

export type MacAccessItem = (typeof MAC_ACCESS_ITEMS)[number];

export const MAC_ACCESS_STATUSES = [...MAC_AUTOMATION_STATUSES, "restart-needed"] as const;

export type MacAccessStatus = (typeof MAC_ACCESS_STATUSES)[number];

export interface MacAccessResult {
  item: MacAccessItem;
  status: MacAccessStatus;
}

export const MAC_ACCESS_STATES = ["granted", "denied", "not-determined", "restricted", "unknown"] as const;

export type MacAccessState = (typeof MAC_ACCESS_STATES)[number];

export const MAC_HEALTH_AUTOMATION_APPS = [
  "finder",
  "system-events",
  "terminal",
  "davinci-resolve",
  ...MAC_AUTOMATION_TARGETS,
] as const;

export type MacHealthAutomationApp = (typeof MAC_HEALTH_AUTOMATION_APPS)[number];

export const MAC_HEALTH_CAPABILITIES = [
  "full-disk-access",
  "files-and-folders",
  "removable-volumes",
  "accessibility",
  "screen-recording",
  "automation",
] as const;

export type MacHealthCapability = (typeof MAC_HEALTH_CAPABILITIES)[number];

export const MAC_HEALTH_STATES = [
  "granted",
  "denied",
  "not-asked",
  "not-installed",
  "not-running",
  "not-tested",
  "failed",
] as const;

export type MacHealthState = (typeof MAC_HEALTH_STATES)[number];

export const MAC_HEALTH_REASONS = [
  "probe-ok",
  "probe-not-permitted",
  "probe-error",
  "probe-timeout",
  "macos-reports-denied",
  "macos-not-asked",
  "screen-recording-off",
  "no-volumes",
  "app-not-installed",
  "app-not-running",
  "apple-event-ok",
  "apple-event-failed",
  "unsupported-platform",
] as const;

export type MacHealthReason = (typeof MAC_HEALTH_REASONS)[number];

export const MAC_HEALTH_FOLDERS = ["desktop", "documents", "downloads"] as const;

export type MacHealthFolder = (typeof MAC_HEALTH_FOLDERS)[number];

export interface MacHealthDetail {
  name: string;
  state: MacHealthState;
  reason: MacHealthReason;
}

export interface MacHealthTarget {
  capability: MacHealthCapability;
  app: MacHealthAutomationApp | null;
}

export interface MacPermissionCheck extends MacHealthTarget {
  state: MacHealthState;
  reason: MacHealthReason;
  details: MacHealthDetail[];
  appVersion: string | null;
}

export interface MacPermissionHealth {
  checkedAt: string;
  checks: MacPermissionCheck[];
}

export const LOCAL_SIGNER_STATES = ["ready", "untrusted", "missing", "unknown"] as const;

export type LocalSignerState = (typeof LOCAL_SIGNER_STATES)[number];

export const APP_SIGNATURE_KINDS = ["local-signer", "developer-id", "ad-hoc", "other", "unsigned", "unknown"] as const;

export type AppSignatureKind = (typeof APP_SIGNATURE_KINDS)[number];

export interface LocalSigningStatus {
  signer: LocalSignerState;
  appSignature: AppSignatureKind;
  canSetUp: boolean;
}

export const LOCAL_SIGNING_STEPS = ["starting", "trusting", "key-access", "finishing"] as const;

export type LocalSigningStep = (typeof LOCAL_SIGNING_STEPS)[number];

export const LOCAL_SIGNING_FAILURES = [
  "unsupported-platform",
  "script-missing",
  "duplicate-certificate",
  "trust-declined",
  "timed-out",
  "failed",
] as const;

export type LocalSigningFailure = (typeof LOCAL_SIGNING_FAILURES)[number];

export interface LocalSigningSetupResult {
  status: LocalSigningStatus;
  failure: LocalSigningFailure | null;
}

export interface BackgroundProcess {
  id: string;
  pid: number;
  command: string;
  startedAt: number;
  ports: number[];
  agentId: string | null;
}

export function isBackgroundProcess(value: unknown): value is BackgroundProcess {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.id) &&
    integerInRange(value.pid, 1, Number.MAX_SAFE_INTEGER) &&
    isString(value.command) &&
    isFiniteNumber(value.startedAt) &&
    Array.isArray(value.ports) &&
    value.ports.every((port) => integerInRange(port, 1, 65_535)) &&
    (value.agentId === null || isIdentifier(value.agentId))
  );
}

export const COMPUTER_USE_STATUSES = [
  "unsupported",
  "driver-missing",
  "permissions-required",
  "restart-required",
  "ready",
  "error",
] as const;

type ComputerUseStatus = (typeof COMPUTER_USE_STATUSES)[number];

export interface ComputerUsePermission {
  id: MacPermissionId;
  granted: boolean;
}

export interface ComputerUseState {
  status: ComputerUseStatus;
  permissions: readonly ComputerUsePermission[];
  message: string | null;
}

export interface ComputerUsePermissionApp {
  name: string;
  iconDataUrl: string | null;
}

export interface ComputerUseHighlightPlacement {
  x: number;
  y: number;
  width: number;
  height: number;
  cornerRadius: number;
  windowTitle: string;
  cursor: ComputerUseCursorPoint | null;
  covered: readonly ComputerUseCoveredArea[];
}

export interface ComputerUseCoveredArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputerUseCursorPoint {
  x: number;
  y: number;
}

export interface ChatWindowTarget {
  serverId: string;
  agentId: string;
}

export const EDIT_COMMANDS = ["undo", "redo"] as const;

export type EditCommand = (typeof EDIT_COMMANDS)[number];

export interface EditCommandRequest {
  command: EditCommand;
}

export interface SentMessageStats {
  firstSentAt: string | null;
  sentCount: number;
}

export type ExternalDestination =
  | "opencode-install"
  | "opencode-auth"
  | "agent-setup"
  | "claude-install"
  | "hermes-install"
  | "grok-bot-export"
  | "chrome-extension"
  | "mac-screen-recording"
  | "mac-microphone"
  | "mac-accessibility"
  | "mac-automation"
  | "mac-full-disk-access"
  | "mac-files-and-folders"
  | "webhook-relay-guide";
