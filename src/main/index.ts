import { homedir, uptime } from "node:os";
import { join, resolve } from "node:path";
import {
  type AgentEvent,
  type AgentSummary,
  type AppLogoColor,
  DEFAULT_QUIT_GUARD,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
  type OwnerProfile,
  type QuitGuard,
} from "@marion/contracts/ipc";
import { createFormat, localeDirection, resolveLocale, translateFor, withHourCycle } from "@marion/i18n";
import { localizeSourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import {
  app,
  BrowserWindow,
  clipboard,
  crashReporter,
  dialog,
  type NativeImage,
  Notification,
  nativeImage,
  net,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  session,
  shell,
  systemPreferences,
} from "electron";
import { localTimezone } from "../backend/agent/routine-tools";
import { replaceInvalidLinuxSystemLanguages } from "../backend/browser-policy";
import { runCauseEffect } from "../backend/effect-boundary";
import { LATEST_SCHEMA_VERSION, NewerDatabaseError } from "../backend/marion-database-schema";
import { perfTime } from "../backend/perf-probe-hooks";
import { OWNER_NOTIFICATION_KEY } from "./agent-notification-level-store";
import { watchAppArchive } from "./app-archive-watch";
import { readAppVariant, resolveAppIconPath, resolveLogoColorIconPath, resolveMenuBarIconPath } from "./app-icon";
import { readSavedTransparentWindow } from "./appearance-service";
import {
  APPEARANCE_PREFERENCE_FILE,
  type ApplicationServices,
  createApplicationServices,
} from "./application-services";
import { BackgroundMode, rememberUpdateRelaunch, takeBackgroundRelaunch } from "./background-mode";
import { BackgroundPark, backgroundParkDelay } from "./background-park";
import { isBackgroundLaunch, relaunchArguments } from "./background-service";
import { type BackgroundTray, createBackgroundTray } from "./background-tray";
import { windowsStayInBackground } from "./background-windows";
import { removeClaudeCodeSessionEnvironment } from "./claude-session-environment";
import { guardConsoleOutput } from "./console-output";
import { APP_URL_SCHEME, type DeepLink, findDeepLink, parseDeepLink } from "./deep-link-router";
import { requestNotificationPermission, showRetainedNotification } from "./desktop-notifications";
import {
  APP_DISPLAY_NAME,
  developmentFilesHome,
  developmentUserDataName,
  developmentWorktreeColor,
  PACKAGED_USER_DATA_NAME,
  readDevelopmentInstanceId,
  readDevelopmentRemoteDebuggingPort,
} from "./development-profile";
import { tintDevelopmentIcon } from "./development-worktree-icon";
import { stopStuckExitAfterLimit } from "./exit-watchdog";
import { filePreviewPages } from "./file-preview-pages";
import { hostAllowsTenantLaunch } from "./host-update-coordinator";
import { acpRegistryIpcHandlers } from "./ipc/acp-registry-handlers";
import { agentAdminIpcHandlers } from "./ipc/agent-admin-handlers";
import { agentDockIpcHandlers } from "./ipc/agent-dock-handlers";
import { agentFolderIpcHandlers } from "./ipc/agent-folder-handlers";
import { agentIpcHandlers } from "./ipc/agent-handlers";
import { agentImportIpcHandlers } from "./ipc/agent-import-handlers";
import { agentInstructionsIpcHandlers } from "./ipc/agent-instructions-handlers";
import { appIpcHandlers } from "./ipc/app-handlers";
import { attachmentIpcHandlers } from "./ipc/attachment-handlers";
import { backgroundProcessIpcHandlers } from "./ipc/background-process-handlers";
import { billingIpcHandlers } from "./ipc/billing-handlers";
import { bitwardenConnectorIpcHandlers } from "./ipc/bitwarden-connector-handlers";
import { browserDockIpcHandlers } from "./ipc/browser-dock-handlers";
import { browserIpcHandlers } from "./ipc/browser-handlers";
import { channelFolderIpcHandlers } from "./ipc/channel-folder-handlers";
import { channelMemoryIpcHandlers } from "./ipc/channel-memory-handlers";
import { channelRoutineIpcHandlers } from "./ipc/channel-routine-handlers";
import { computerUseIpcHandlers } from "./ipc/computer-use-handlers";
import { computersIpcHandlers } from "./ipc/computers-handlers";
import { crmIpcHandlers } from "./ipc/crm-handlers";
import { customAgentIpcHandlers } from "./ipc/custom-agent-handlers";
import { customProviderIpcHandlers } from "./ipc/custom-provider-handlers";
import { registerIpcGroups } from "./ipc/define-ipc-group";
import { dynamicIslandIpcHandlers } from "./ipc/dynamic-island-handlers";
import { eventsIpcHandlers } from "./ipc/events-handlers";
import { externalSessionsIpcHandlers } from "./ipc/external-sessions-handlers";
import { githubConnectorIpcHandlers } from "./ipc/github-connector-handlers";
import { gmailConnectorIpcHandlers } from "./ipc/gmail-connector-handlers";
import { hostAdminIpcHandlers } from "./ipc/host-admin-handlers";
import { instanceTransferIpcHandlers } from "./ipc/instance-transfer-handlers";
import { learningIpcHandlers } from "./ipc/learning-handlers";
import { linkAccountIpcHandlers } from "./ipc/link-account-handlers";
import { linuxComputerIpcHandlers } from "./ipc/linux-computer-handlers";
import { macAutomationIpcHandlers } from "./ipc/mac-automation-handlers";
import { marionCodeIpcHandlers } from "./ipc/marion-code-handlers";
import { marionImportIpcHandlers } from "./ipc/marion-import-handlers";
import { marionLifeIpcHandlers } from "./ipc/marion-life-handlers";
import { marionStatsIpcHandlers } from "./ipc/marion-stats-handlers";
import { mcpServerIpcHandlers } from "./ipc/mcp-server-handlers";
import { memoryIpcHandlers } from "./ipc/memory-handlers";
import { messagingGatewaysIpcHandlers } from "./ipc/messaging-gateways-handlers";
import { missionIpcHandlers } from "./ipc/mission-handlers";
import { notificationIpcHandlers } from "./ipc/notification-handlers";
import { onePasswordConnectorIpcHandlers } from "./ipc/onepassword-connector-handlers";
import { passwordManagersIpcHandlers } from "./ipc/password-managers-handlers";
import { phoneAccessIpcHandlers } from "./ipc/phone-access-handlers";
import { pluginIpcHandlers } from "./ipc/plugin-handlers";
import { profileIpcHandlers } from "./ipc/profile-handlers";
import { providerAdminIpcHandlers } from "./ipc/provider-admin-handlers";
import { providerDetectionIpcHandlers } from "./ipc/provider-detection-handlers";
import { providerIpcHandlers } from "./ipc/provider-handlers";
import { remoteFileCalls } from "./ipc/remote-file-calls";
import { routineFeedIpcHandlers } from "./ipc/routine-feed-handlers";
import { routineIpcHandlers } from "./ipc/routine-handlers";
import { screenshotIpcHandlers } from "./ipc/screenshot-handlers";
import { sessionsIpcHandlers } from "./ipc/sessions-handlers";
import { sharedTableIpcHandlers } from "./ipc/shared-table-handlers";
import { skillIpcHandlers } from "./ipc/skill-handlers";
import { storageIpcHandlers } from "./ipc/storage-handlers";
import { taskTeachIpcHandlers } from "./ipc/task-teach-handlers";
import { updateIpcHandlers } from "./ipc/update-handlers";
import { vaultIpcHandlers } from "./ipc/vault-handlers";
import { voiceIpcHandlers } from "./ipc/voice-handlers";
import { webhookRelayIpcHandlers } from "./ipc/webhook-relay-handlers";
import { workflowIpcHandlers } from "./ipc/workflow-handlers";
import { AgentWorkWatch, KeepAwake } from "./keep-awake";
import { releaseKeychain, runSecurity } from "./keychain-release";
import { stopAppImageCrashpadHandlerAtExit } from "./linux-appimage-crashpad";
import { relaunchApp } from "./linux-appimage-relaunch";
import { configureLinuxGpu, readLinuxGpuMode } from "./linux-gpu-mode";
import { configureLinuxPasswordStore } from "./linux-password-store";
import {
  keepAboveAppsXWayland,
  restartOnXWaylandForAboveApps,
  restartOnXWaylandForSoftwareRendering,
  restartOnXWaylandWithoutMonitor,
  setAboveAppsXWayland,
  takeXWaylandRestartMarker,
} from "./linux-wayland-output";
import { MacHapticFeedback } from "./mac-haptic-feedback";
import {
  configureApplicationMenu,
  createMainWindowController,
  createMainWindowHolder,
  hideWindowsForQuit,
  isHelperWindow,
  type MenuQuitSource,
  openWindowsInBackground,
  setBeforeMainWindowPresent,
  showMainWindow,
  windowsOpenInBackground,
} from "./main-window";
import { ensureMacApplicationPresence, secondLaunchResponse } from "./main-window-state";
import { allocateMarionCodePorts, MARION_CODE_PORTS_FILE } from "./marion-code/marion-code-ports";
import { recoverFromNewerDatabase } from "./newer-database-recovery";
import { removeOrcaPaneEnvironment } from "./orca-pane-environment";
import { failureGroup, OutageMonitor } from "./outage-monitor";
import { ownerAwayAfter } from "./owner-presence";
import { ensurePrivateProfile } from "./profile-permissions";
import { flushMainLog, startMainLog } from "./provider-log";
import { createReleaseReadyNotifier } from "./release-ready-notifier";
import { createRendererForwarders } from "./renderer-forwarders";
import { broadcastToRenderers, sendToRenderer } from "./renderer-ipc";
import { RoutineWake } from "./routine-wake";
import { RunMarker, type UncleanExitProperties } from "./run-marker";
import { electronScreenshotImages } from "./screenshot-images";
import { screenshotSourceFor } from "./screenshot-source";
import { runsAsServer } from "./server-mode";
import {
  START_LOOP_EXIT_CODE,
  type StartHaltReason,
  type StartHaltRecord,
  startHaltReason,
  takeServerStartGuardTest,
  takeStartHalt,
  writeStartHalt,
} from "./server-start-halt";
import { configureContentSecurityPolicy, configureRendererPermissions } from "./session-configuration";
import { OWNER_PIN_KEY } from "./sidebar-pin-store";
import { singleInstanceExitMessage, singleInstanceOwnerPid } from "./single-instance-owner";
import { StartAttempts, takeForcedRendererStop, takeForcedStartFailure } from "./start-attempts";
import { compatiblePreviousRelease, readDatabaseSchemaVersion } from "./start-recovery-release";
import { openStartRecoveryWindow, type StartRecovery } from "./start-recovery-window";
import { trustSystemCertificates } from "./system-certificates";
import { systemHourCycle } from "./system-hour-cycle";
import { TeardownRegistry } from "./teardown-registry";
import type { TraceFile } from "./trace-file";
import { setIpcCallObserver } from "./trusted-ipc";
import { macShipItDirectory, shipItInstallInProgress } from "./update-install-guard";
import { UPDATE_INSTALL_TIMEOUT_MS } from "./update-service";
import { setInitialWindowGlass, setWindowAppearance } from "./window-appearance";
import { placeWindowButtons } from "./window-buttons";
import { restartOutsideWindowsPackage } from "./windows-package-restart";

guardConsoleOutput([process.stdout, process.stderr], () => {
  if (!app.isPackaged) app.quit();
});
if (app.isPackaged) delete process.env.ELECTRON_RENDERER_URL;

const logger = createMarionLogger("main");

let crashTrace: TraceFile | null = null;
let runMarker: RunMarker | null = null;
let previousUncleanExit: UncleanExitProperties | null = null;
let startAttempts: StartAttempts | null = null;
let previousStartHalt: StartHaltRecord | null = null;
let startHaltExitCode: number | null = null;
let openStartRecovery: StartRecovery | null = null;
process.on("unhandledRejection", (reason) => reportMainProcessFailure("unhandledRejection", reason));
process.on("uncaughtExceptionMonitor", (error, origin) => reportMainProcessFailure(origin, error));

let exceptionErrorBoxHidden = false;

function hideExceptionErrorBox(): void {
  if (exceptionErrorBoxHidden) return;
  exceptionErrorBoxHidden = true;
  process.on("uncaughtException", () => {});
}

type ExitReason =
  | "main_window_closed"
  | "signal"
  | "session_end"
  | "menu"
  | "shortcut"
  | "tray"
  | "update"
  | "quit"
  | "start_loop";
let exitRecorded = false;

function recordExit(reason: ExitReason): void {
  if (exitRecorded) return;
  exitRecorded = true;
  startAttempts?.quitting();
  logger.info(`Quitting: ${reason}.`);
  runMarker?.quitting(reason);
  if (!crashTrace) return;
  crashTrace.record({ kind: "exit", name: reason, durationMs: 0, outcome: "requested" });
  Effect.runFork(crashTrace.flush());
}

function quitFor(reason: ExitReason): void {
  recordExit(reason);
  app.quit();
}

function reportMainProcessFailure(origin: "uncaughtException" | "unhandledRejection", error: unknown): void {
  logger.error(`Main process ${origin}:`, toLogValue(error));
  if (origin === "uncaughtException") startAttempts?.failed("exception");
  if (!crashTrace) return;
  crashTrace.record({ kind: "crash", name: origin, durationMs: 0, outcome: "reported" });
  Effect.runFork(crashTrace.flush());
}

try {
  trustSystemCertificates();
} catch (error) {
  logger.warn("Could not read the system certificate store; Node uses its bundled roots only:", toLogValue(error));
}

const commandLineUserDataDirectory = app.commandLine.getSwitchValue("user-data-dir").trim();
removeClaudeCodeSessionEnvironment(process.env);
removeOrcaPaneEnvironment(process.env);
const forcedStartFailure = takeForcedStartFailure(process.env, app.isPackaged);
const forcedRendererStop = takeForcedRendererStop(process.env, app.isPackaged);
const serverMode = runsAsServer();
const serverStartGuard = takeServerStartGuardTest(process.env, app.isPackaged) || serverMode;
if (windowsStayInBackground() || (!app.isPackaged && process.env.MARION_DEV_WINDOW_FOCUS === "background"))
  openWindowsInBackground();
const developmentRemoteDebuggingPort = !app.isPackaged
  ? readDevelopmentRemoteDebuggingPort(process.env.MARION_DEV_REMOTE_DEBUGGING_PORT)
  : null;
app.commandLine.appendSwitch("disable-features", "FedCm");
if (developmentRemoteDebuggingPort) {
  app.commandLine.appendSwitch("remote-debugging-port", developmentRemoteDebuggingPort);
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
}
if (configureLinuxPasswordStore())
  logger.info(`No Chromium keyring for "${process.env.XDG_CURRENT_DESKTOP ?? ""}"; using gnome-libsecret.`);
const usesDevelopmentProfile = !commandLineUserDataDirectory && !app.isPackaged;
if (commandLineUserDataDirectory) {
  app.setPath("userData", resolve(commandLineUserDataDirectory));
} else if (usesDevelopmentProfile) {
  app.setPath(
    "userData",
    join(
      app.getPath("appData"),
      developmentUserDataName(readDevelopmentInstanceId(process.env.MARION_DEV_INSTANCE_ID)),
    ),
  );
} else {
  app.setPath("userData", join(app.getPath("appData"), PACKAGED_USER_DATA_NAME));
}
if (process.platform === "darwin") ensurePrivateProfile(app.getPath("userData"));
app.setName(APP_DISPLAY_NAME);
const systemTimezone = localTimezone;
app.enableSandbox();
if (
  app.isPackaged &&
  (await Effect.runPromise(
    restartOutsideWindowsPackage(process.env, process.argv, (value) => parseDeepLink(value) !== null),
  ))
)
  process.exit(0);
const startedOnXWayland = takeXWaylandRestartMarker(process.env, process.argv);
if (
  app.isPackaged &&
  ((await Effect.runPromise(restartOnXWaylandForAboveApps(process.env, app.getPath("userData")))) ||
    (await Effect.runPromise(
      restartOnXWaylandForSoftwareRendering(
        process.env,
        !readLinuxGpuMode(app.getPath("userData"), false).hardwareAcceleration,
      ),
    )) ||
    (await Effect.runPromise(restartOnXWaylandWithoutMonitor(process.env))))
)
  app.exit(0);
if (
  process.platform === "darwin" &&
  app.isPackaged &&
  Effect.runSync(
    shipItInstallInProgress({
      userDataPath: app.getPath("userData"),
      shipItDirectory: macShipItDirectory(),
      currentVersion: app.getVersion(),
      now: Date.now(),
    }),
  )
)
  process.exit(0);
const hasSingleInstanceLock = app.requestSingleInstanceLock();
const backgroundMode = new BackgroundMode({
  startedInBackground:
    process.platform === "darwin" &&
    (isBackgroundLaunch(process.argv) ||
      (hasSingleInstanceLock && takeBackgroundRelaunch(app.getPath("userData"), Date.now()))),
  app: {
    setActivationPolicy: (policy) => app.setActivationPolicy(policy),
    showDock: () => (windowsOpenInBackground() ? Promise.resolve() : (app.dock?.show() ?? Promise.resolve())),
    hideDock: () => app.dock?.hide(),
  },
  log: (message) => logger.info(message),
});
setBeforeMainWindowPresent(() => {
  void backgroundMode.enterForeground();
});
if (hasSingleInstanceLock) {
  startMainLog(join(app.getPath("userData"), "logs"));
  crashReporter.start({ uploadToServer: false });
  if (process.platform === "darwin" && app.isPackaged && backgroundMode.startedInBackground)
    logger.info("Background start: the Keychain check waits for the next start with a window.");
  else if (process.platform === "darwin" && app.isPackaged)
    releaseKeychain({
      userDataPath: app.getPath("userData"),
      serviceName: `${app.getName()} Safe Storage`,
      security: runSecurity,
    });
  ({ marker: runMarker, previous: previousUncleanExit } = RunMarker.start({
    userDataPath: app.getPath("userData"),
    crashDumpsPath: app.getPath("crashDumps"),
    appVersion: app.getVersion(),
    server: serverMode,
    now: Date.now(),
    bootedAt: Date.now() - uptime() * 1_000,
  }));
  if (previousUncleanExit)
    logger.warn(
      `The previous run did not quit cleanly (${previousUncleanExit.phase}, ${previousUncleanExit.uptime_class}, ${previousUncleanExit.crash_dump_count} crash dumps).`,
    );
  {
    startAttempts = StartAttempts.begin({
      userDataPath: app.getPath("userData"),
      crashDumpsPath: app.getPath("crashDumps"),
      appVersion: app.getVersion(),
      schemaVersion: LATEST_SCHEMA_VERSION,
      now: Date.now(),
      bootedAt: Date.now() - uptime() * 1_000,
    });
    const attempts = startAttempts.summary();
    if (serverStartGuard) {
      previousStartHalt = takeStartHalt(app.getPath("userData"));
      if (previousStartHalt)
        logger.warn(
          `The previous run of Marion Agent ${previousStartHalt.appVersion} stopped its start loop (${previousStartHalt.reason}). This start tries again.`,
        );
    }
    if (attempts.consecutiveFailures > 0)
      logger.warn(
        `Marion Agent ${attempts.appVersion} did not finish its start ${attempts.consecutiveFailures} times in a row (previous start: ${attempts.previousOutcome}, last failure: ${attempts.lastFailure ?? "none"}).`,
      );
    if (process.platform === "darwin" && (attempts.consecutiveFailures > 0 || forcedStartFailure !== null))
      systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true });
  }
  stopAppImageCrashpadHandlerAtExit();
  stopStuckExitAfterLimit(join(app.getPath("userData"), "logs"));
  if (startedOnXWayland === "monitor")
    logger.warn("The Wayland session had no monitor, so Marion Agent uses XWayland until the next start.");
  if (startedOnXWayland === "above-apps")
    logger.info("The agent dock or the Dynamic Island shows above other apps, so Marion Agent uses XWayland.");
  if (startedOnXWayland === "software-rendering")
    logger.info("Software rendering is on, so Marion Agent uses XWayland: on Wayland its window can stay empty.");
}
configureLinuxGpu({
  userDataPath: app.getPath("userData"),
  ownsInstance: hasSingleInstanceLock,
  server: serverMode,
});
const appVariant = readAppVariant(process.env.MARION_APP_VARIANT, app.isPackaged);
const appIconPath = resolveAppIconPath({
  variant: appVariant,
  platform: process.platform,
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  sourceRoot: resolve(__dirname, "../.."),
});
protocol.registerSchemesAsPrivileged([
  {
    scheme: "marion-app",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "marion-attachment",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  {
    scheme: "marion-remote-attachment",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
  {
    scheme: "marion-visual",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "marion-remote-visual",
    privileges: { standard: true, secure: true },
  },
  {
    scheme: "marion-video",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
  {
    scheme: "marion-avatar",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "marion-remote-avatar",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "marion-server-logo",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
  {
    scheme: "marion-remote-server-logo",
    privileges: { standard: true, secure: true, supportFetchAPI: true },
  },
]);

let services: ApplicationServices | null = null;
const macHapticFeedback = new MacHapticFeedback();
let isQuitting = false;
let shutdownStarted = false;
let shutdownDone = false;
let relaunchRequested = false;
let quitStarted = false;

type RendererDeepLink = Exclude<DeepLink, { kind: "mcp-auth" }>;

let pendingDeepLink: RendererDeepLink | null = takeRendererDeepLink(findDeepLink(process.argv));
let openWhenStarted = false;
let deepLinkReceiverReady = false;

const MAIN_WINDOW_STATE_FILE = "marion-main-window-state-v1.json";
const OUTAGE_CHECK_MS = 10_000;
const AGENT_WORK_AWAKE_CHECK_MS = 30_000;
const AGENT_WORK_RUNTIME_CHECK_MS = 1_000;

{
  const quitAfterSignal = () => {
    quitStarted = true;
    quitFor("signal");
  };
  process.once("SIGINT", quitAfterSignal);
  process.once("SIGTERM", quitAfterSignal);
  process.once("SIGHUP", quitAfterSignal);
}

const teardown = new TeardownRegistry({
  reportError: (name, error) => logger.error(`Unable to shut down ${name}:`, toLogValue(error)),
});

const windowHolder = createMainWindowHolder();

const {
  closeChatNotifications,
  forwardAgentEvent,
  forwardWorkflowNotice,
  forwardBrowserDisplayState,
  forwardUpdateStatus,
  forwardUpdatePreference,
  forwardVoiceModelStatus,
  forwardVoiceStreamTranscript,
  forwardVoiceLiveEvent,
  forwardSpeechModelStatus,
  forwardVoiceServerSettings,
  forwardProviderRuntimeStatus,
  forwardGitHubConnectorStatus,
  forwardLinkAccountStatus,
  forwardOnePasswordConnectorStatus,
  forwardBitwardenConnectorStatus,
  forwardGmailConnectorStatus,
  forwardPasswordManagerStatus,
  forwardVaultState,
} = createRendererForwarders({
  getMainWindow: () => windows.getMainWindowWithPage(),
  getChatWindows: () => windows.getChatWindows(),
  chatWindowTarget: (window) => windows.chatWindowTarget(window),
  getAgentService: () => services?.service ?? null,
  getLocalPerson: () => services?.person ?? null,
  localServerName: () => services?.teamStore.getIdentity()?.serverName ?? null,
  localServerNotificationLevel: () => services?.agentNotificationLevels.serverLevel(OWNER_NOTIFICATION_KEY) ?? "all",
  showMainWindow,
  getTranslate: () => services?.language.translate ?? translateFor("en"),
  getFormat: () => {
    const locale = services?.language.locale ?? "en";
    return createFormat(locale, withHourCycle(locale, systemHourCycle()));
  },
  desktopNotificationsEnabled: () => services?.notificationPreference.get().desktopNotifications ?? true,
  notificationPreviewEnabled: () => services?.notificationPreference.get().messagePreview ?? true,
  ownAgentNotificationLevels: () => services?.agentNotificationLevels.levels(OWNER_NOTIFICATION_KEY) ?? new Map(),
  openMainWindow: () => windows.ensureMainWindow(),
  ownerAway: () => ownerAwayAfter(powerMonitor.getSystemIdleTime()),
  urgentAlert: (alert) => {
    const phoneAccess = services?.phoneAccess;
    if (!phoneAccess) return;
    void runCauseEffect(phoneAccess.urgentAlert(alert)).catch((error: unknown) =>
      logger.warn("An urgent phone alert could not be sent.", toLogValue(error)),
    );
  },
});

function workingAgents(): AgentSummary[] {
  if (!services) return [];
  return services.service.workingAgents();
}

function workingBotCount(): number {
  if (!services) return 0;
  const ids = new Set(workingAgents().map((agent) => agent.id));
  for (const id of services.service.missions.runningAgentIds()) ids.add(id);
  return ids.size;
}

let quitWhileWorkingAsked = false;

function quitCompletely(source: "menu" | "tray"): void {
  const count = workingBotCount();
  if (count === 0) {
    quitFor(source);
    return;
  }
  if (quitWhileWorkingAsked) return;
  quitWhileWorkingAsked = true;
  const translate = services?.language.translate ?? translateFor(resolveLocale("system", app.getLocale()));
  logger.info(`Quit completely asks first: ${count} bots are working.`);
  app.focus({ steal: true });
  void dialog
    .showMessageBox({
      type: "warning",
      message: translate("menu.quitWorkingTitle", { count }),
      detail: translate("menu.quitWorkingBody"),
      buttons: [translate("menu.quitWorkingConfirm"), translate("common.cancel")],
      defaultId: 1,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0 && !isQuitting) quitFor(source);
      else logger.info("Quit completely was cancelled. Marion Agent keeps running in the background.");
    })
    .catch((error: unknown) => logger.warn("The quit question could not show.", toLogValue(error)))
    .finally(() => {
      quitWhileWorkingAsked = false;
    });
}

function quitGuard(): QuitGuard {
  if (runsInBackground()) return "never";
  return services?.appBehavior.quitGuard ?? DEFAULT_QUIT_GUARD;
}

function runsInBackground(): boolean {
  return process.platform === "darwin" && (services?.appBehavior.runsInBackground ?? false);
}

function quitOrStayInBackground(source: MenuQuitSource): void {
  if (runsInBackground()) returnToBackground();
  else quitFor(source);
}

function isUserWindow(window: BrowserWindow): boolean {
  return !window.isDestroyed() && window.isFocusable() && !isHelperWindow(window);
}

function visibleUserWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    (window) => isUserWindow(window) && (window.isVisible() || window.isMinimized()),
  );
}

const backgroundPark = new BackgroundPark({
  delayMs: backgroundParkDelay(process.env, app.isPackaged),
  host: {
    runsInBackground,
    visibleWindows: () => visibleUserWindows().length,
    enterBackground: () => backgroundMode.enterBackground(),
    pageBusy: () => windows.pageBusy(),
    park: async () => {
      const window = windowHolder.current;
      if (window && !window.isDestroyed() && !window.isVisible()) await windows.parkMainWindow(window);
    },
    log: (message) => logger.info(message),
  },
});

app.on("browser-window-created", (_event, window) => {
  const hidden = () =>
    setImmediate(() => {
      if (process.platform === "darwin" && app.isHidden()) return;
      backgroundPark.windowHidden();
    });
  window.on("hide", hidden);
  window.on("closed", hidden);
  window.on("show", () => {
    if (!isUserWindow(window)) return;
    backgroundPark.windowShown();
    if (runsInBackground()) void backgroundMode.enterForeground();
  });
});

function returnToBackground(): void {
  const main = windowHolder.current;
  for (const window of visibleUserWindows()) {
    if (window === main) window.hide();
    else window.close();
  }
  backgroundPark.windowHidden();
}

function closedToBackground(): void {
  backgroundPark.windowHidden();
}

const windows = createMainWindowController({
  holder: windowHolder,
  statePath: join(app.getPath("userData"), MAIN_WINDOW_STATE_FILE),
  appIconPath,
  stopsFirstRenderer: forcedRendererStop === "first-load",
  isQuitting: () => isQuitting,
  keepRunningInBackground: () => services?.appBehavior.keepRunningInBackground ?? false,
  getServices: () => services,
  getTranslate: () => services?.language.translate ?? translateFor(resolveLocale("system", app.getLocale())),
  getLayoutDirection: () => localeDirection(services?.language.locale ?? resolveLocale("system", app.getLocale())),
  onRendererLoadStarted: () => {
    deepLinkReceiverReady = false;
    filePreviewPages.clear();
  },
  onRendererGone: () => {
    deepLinkReceiverReady = false;
    filePreviewPages.clear();
    services?.browser.releaseUserControlHeldBy({ kind: "local" });
  },
  onMainWindowCreated: (window) => {
    attachQuitOnMainWindowClose(window);
  },
  reportError: (message, error) => logger.error(message, toLogValue(error)),
  quitFromShortcut: () => quitOrStayInBackground("shortcut"),
  workingAgents,
  quitGuard,
  onHiddenWhileWorking: (hidden) => backgroundTray?.setHiddenWhileWorking(hidden),
  onClosedToBackground: closedToBackground,
});

let appIconColorImage: NativeImage | undefined;
const dockShowsBundleIcon = process.platform === "darwin" && app.isPackaged && appVariant === "production";
let backgroundTray: BackgroundTray | null = null;

function applyAppIconColor(color: AppLogoColor, chosen: boolean): void {
  const worktreeIcon = developmentWorktreeIcon();
  if (worktreeIcon) {
    showAppIcon(worktreeIcon);
    return;
  }
  if (appVariant !== "production") return;
  if (dockShowsBundleIcon && !chosen) return;
  const icon = nativeImage.createFromPath(
    resolveLogoColorIconPath({
      color,
      platform: process.platform,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sourceRoot: resolve(__dirname, "../.."),
    }),
  );
  if (icon.isEmpty()) return;
  showAppIcon(icon);
}

let developmentIcon: NativeImage | null | undefined;
function developmentWorktreeIcon(): NativeImage | null {
  if (developmentIcon !== undefined) return developmentIcon;
  const icon = appVariant === "dev" && !app.isPackaged ? nativeImage.createFromPath(appIconPath) : null;
  developmentIcon =
    icon && !icon.isEmpty() ? tintDevelopmentIcon(icon, developmentWorktreeColor(resolve(__dirname, "../.."))) : null;
  return developmentIcon;
}

function showAppIcon(icon: NativeImage): void {
  if (process.platform === "darwin") {
    app.dock?.setIcon(icon);
    return;
  }
  if (!appIconColorImage)
    app.on("browser-window-created", (_event, window) => window.setIcon(appIconColorImage ?? icon));
  appIconColorImage = icon;
  for (const window of BrowserWindow.getAllWindows()) window.setIcon(icon);
  backgroundTray?.setIcon(icon);
}

function attachQuitOnMainWindowClose(window: BrowserWindow): void {
  if (process.platform === "darwin") return;
  window.on("closed", () => {
    recordExit("main_window_closed");
    app.quit();
  });
}

function registerIpcHandlers({
  service,
  localSignInPages,
  providerRuntimes,
  providerCredentials,
  mailbox,
  browser,
  browserPictureInPicture,
  detachedBrowserWindow,
  browserDock,
  updater,
  setupFile,
  updatePreferenceFile,
  requestedUpdate,
  idleRestart,
  describeRestartReadiness,
  approvalAutomation,
  fullAccess,
  agentAdminSettings,
  agentHostSettings,
  agentDefaultsSettings,
  agentFolders,
  channelFolders,
  agentInstructions,
  browserProfiles,
  language,
  logoColor,
  appearance,
  interfaceSize,
  notificationPreference,
  busyMessageMode,
  agentDefaults,
  agentMemoryLimit,
  memoryReview,
  skillLearning,
  browsingMemory,
  remoteChatContent,
  mcpAccess,
  serverTimezone,
  hostTurnLimits,
  serverPersonality,
  promptCacheTtl,
  claudeUserSetup,
  cacheExpiryCompaction,
  claudeCompactWindow,
  geminiReserve,
  geminiBatchKey,
  providerEnvironment,
  modelVisibility,
  externalLinkPreference,
  externalLinks,
  openLink,
  appBehavior,
  agentInitialization,
  sidebarLayout,
  sidebarPins,
  agentNotificationLevels,
  person,
  ownerProfile,
  skills,
  pluginCatalog,
  githubConnector,
  linkAccount,
  onePasswordConnector,
  bitwardenConnector,
  gmail,
  passwordManagers,
  vault,
  externalSessions,
  desktopSessionContinuer,
  desktopSessionOverrides,
  routineFeed,
  events,
  customProviderChanges,
  customAgentChanges,
  acpRegistry,
  providerDetection,
  providerDetectionSettings,
  agentImport,
  hermesImport,
  marionImport,
  billing,
  marionStats,
  localMemory,
  workloadSettings,
  learningIpc,
  instanceTransfer,
  voice,
  speech,
  voiceServer,
  dynamicIsland,
  agentDock,
  cuaDriver,
  computerUsePermissionHelp,
  storageUsage,
  libraryFoldersService,
  workflowFoldersService,
  workflowFiles,
  machineAlerts,
  trace,
  resourceMonitor,
  workflows,
  workflowGitHub,
  crm,
  universalTeam,
  marionLife,
  linuxComputers,
  taskTeach,
  webhookRelaySettings,
  messagingGateways,
  phoneAccess,
  computers,
  marionCode,
}: ApplicationServices): void {
  const getDialogParent = () => windows.getChatWindows().find((window) => window.isFocused()) ?? windowHolder.current;

  registerIpcGroups({
    ...appIpcHandlers({
      service,
      mailbox,
      browser,
      updater,
      setupFile,
      approvalAutomation,
      fullAccess,
      busyMessageMode,
      agentDefaults,
      agentMemoryLimit,
      externalLinkPreference,
      externalLinks,
      openLink,
      openSystemSettings: (url) => shell.openExternal(url),
      appBehavior,
      language,
      logoColor,
      appearance,
      interfaceSize,
      initializeAgent: () => runCauseEffect(agentInitialization.start()),
      appVariant,
      dynamicIslandAvailable: dynamicIsland.available,
      getMainWindow: getDialogParent,
      openChatWindow: windows.openChatWindow,
      chatWindowTargets: windows.chatWindowTargets,
      readerMemberId: () => person.readerMemberId(),
      trace,
      resources: resourceMonitor,
      universalTeam,
    }),
    ...dynamicIslandIpcHandlers({
      dynamicIsland,
      chatRendererIds: () => new Set(windows.getChatWindows().map((window) => window.webContents.id)),
      setXWayland: (enabled) => setAboveAppsXWayland(app.getPath("userData"), "dynamic-island", enabled),
      keepXWayland: () => keepAboveAppsXWayland(app.getPath("userData"), "dynamic-island"),
    }),
    ...agentDockIpcHandlers({
      agentDock,
      setXWayland: (enabled) => setAboveAppsXWayland(app.getPath("userData"), "agent-dock", enabled),
    }),
    ...browserDockIpcHandlers({ browserDock }),
    ...computerUseIpcHandlers({
      cuaDriver,
      openExternal: (url) => shell.openExternal(url),
      permissionHelp: computerUsePermissionHelp,
    }),
    ...macAutomationIpcHandlers({ platform: process.platform }),
    ...backgroundProcessIpcHandlers({
      platform: process.platform,
      agents: () => service.listAgents(),
    }),
    ...providerIpcHandlers({
      service,
      providerRuntimes,
      credentials: providerCredentials,
      openLink,
      signInPages: localSignInPages,
    }),
    ...voiceIpcHandlers({
      voice,
      speech,
      server: voiceServer,
      service,
    }),
    ...profileIpcHandlers({ profile: ownerProfile }),
    ...skillIpcHandlers({ skills, pluginCatalog }),
    ...agentFolderIpcHandlers({
      folders: agentFolders,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...channelFolderIpcHandlers({
      folders: channelFolders,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...agentInstructionsIpcHandlers({ files: agentInstructions }),
    ...githubConnectorIpcHandlers({ githubConnector }),
    ...linkAccountIpcHandlers({ linkAccount }),
    ...onePasswordConnectorIpcHandlers({ onePasswordConnector }),
    ...bitwardenConnectorIpcHandlers({ bitwardenConnector }),
    ...gmailConnectorIpcHandlers({ gmail }),
    ...passwordManagersIpcHandlers({ passwordManagers, openExternal: openLink }),
    ...vaultIpcHandlers({ vault, getMainWindow: getDialogParent, translate: language.translate }),
    ...routineFeedIpcHandlers({ routineFeed }),
    ...sessionsIpcHandlers({ service }),
    ...externalSessionsIpcHandlers(externalSessions, desktopSessionContinuer, desktopSessionOverrides),
    ...eventsIpcHandlers({ events }),
    ...customProviderIpcHandlers(customProviderChanges),
    ...customAgentIpcHandlers({ changes: customAgentChanges }),
    ...acpRegistryIpcHandlers(acpRegistry),
    ...providerDetectionIpcHandlers({
      detection: providerDetection,
      settings: providerDetectionSettings,
    }),
    ...agentImportIpcHandlers({
      agentImport,
      hermesImport,
      getMainWindow: getDialogParent,
      translate: language.translate,
      exportSkillDirectory: app.isPackaged
        ? join(process.resourcesPath, "agent-import")
        : resolve(__dirname, "../../resources/agent-import"),
    }),
    ...instanceTransferIpcHandlers({
      instanceTransfer,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...updateIpcHandlers({
      updater,
      updatePreferenceFile,
      requestedUpdate,
      idleRestart,
      describeReadiness: describeRestartReadiness,
    }),
    ...notificationIpcHandlers({
      notificationPreference,
      translate: language.translate,
      requestPermission: () => requestDesktopNotificationPermission(notificationPreference, language.translate),
      openExternal: (url) => shell.openExternal(url),
    }),
    ...pluginIpcHandlers({
      takePendingPluginSlug: () => takePendingDeepLink("plugin")?.slug ?? null,
    }),
    ...memoryIpcHandlers({ service }),
    ...sharedTableIpcHandlers({ service }),
    ...routineIpcHandlers({ service }),
    ...workflowIpcHandlers({
      workflows,
      events,
      github: workflowGitHub,
      workflowFolders: workflowFoldersService,
      workflowFiles,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...crmIpcHandlers({ crm }),
    ...channelMemoryIpcHandlers({ service }),
    ...channelRoutineIpcHandlers({ service }),
    ...agentAdminIpcHandlers({
      settings: agentAdminSettings,
      hostSettings: agentHostSettings,
      defaultsSettings: agentDefaultsSettings,
      browserProfiles,
      skills,
    }),
    ...hostAdminIpcHandlers({
      serverTimezone,
      hostTurnLimits,
      serverPersonality,
      agentMemoryLimit,
      memoryReview,
      skillLearning,
      browsingMemory,
      remoteChatContent,
      machineAlerts,
      promptCacheTtl,
      claudeUserSetup,
      cacheExpiryCompaction,
      claudeCompactWindow,
      geminiReserve,
      geminiBatchKey,
      providerEnvironment,
      modelVisibility,
    }),
    ...providerAdminIpcHandlers({
      service,
      credentials: providerCredentials,
      runtimes: providerRuntimes,
      customProviders: customProviderChanges,
      signInPages: localSignInPages,
    }),
    ...mcpServerIpcHandlers({
      service,
      mcpAccess,
      startToolRuntimes: () => {
        Effect.runFork(providerRuntimes.ensureToolRuntimes());
      },
      ensureToolRuntimesReady: () => providerRuntimes.ensureToolRuntimesReady(),
      toolRuntimes: () => providerRuntimes.mcpToolRuntimes(),
      writeClipboard: (text) => clipboard.writeText(text),
    }),
    ...attachmentIpcHandlers({
      service,
      mailbox,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...marionLifeIpcHandlers(marionLife),
    ...webhookRelayIpcHandlers(webhookRelaySettings),
    ...messagingGatewaysIpcHandlers(messagingGateways),
    ...phoneAccessIpcHandlers(phoneAccess),
    ...computersIpcHandlers(
      computers,
      remoteFileCalls({ computers, getMainWindow: getDialogParent, translate: language.translate }),
      () =>
        new Set(
          [windowHolder.current, ...windows.getChatWindows()].flatMap((window) =>
            window && !window.isDestroyed() ? [window.webContents.id] : [],
          ),
        ),
    ),
    ...missionIpcHandlers(() => service.missions),
    ...marionCodeIpcHandlers({ marionCode, getMainWindow: getDialogParent }),
    ...linuxComputerIpcHandlers(linuxComputers),
    ...taskTeachIpcHandlers(taskTeach),
    ...marionImportIpcHandlers({ marionImport, getMainWindow: getDialogParent, translate: language.translate }),
    ...billingIpcHandlers(billing),
    ...marionStatsIpcHandlers({
      marionStats,
      localMemory,
      workloadSettings,
      getMainWindow: getDialogParent,
      translate: language.translate,
    }),
    ...learningIpcHandlers(learningIpc),
    ...screenshotIpcHandlers({
      source: screenshotSourceFor(process.platform),
      images: electronScreenshotImages,
      service,
    }),
    ...storageIpcHandlers({
      storage: storageUsage,
      libraryFolders: libraryFoldersService,
      machine: machineAlerts,
      providerRuntimes,
      mailbox,
      getMainWindow: getDialogParent,
      translate: language.translate,
      agents: () => service.listAgents(),
      openPath: (path) => shell.openPath(path),
    }),
    ...agentIpcHandlers({
      service,
      sidebarLayout,
      libraryFolders: libraryFoldersService,
      sidebarPins,
      person,
      agentNotificationLevels,
      skills,
      openExternal: openLink,
      modelVisibility,
      closeChatNotifications,
    }),
    ...browserIpcHandlers({
      browserPictureInPicture,
      detachedBrowserWindow,
      browser,
    }),
  });
}

function requestDesktopNotificationPermission(
  preference: ApplicationServices["notificationPreference"],
  translate: ApplicationServices["language"]["translate"],
): Promise<void> {
  return runCauseEffect(
    requestNotificationPermission({
      platform: process.platform,
      preference,
      showWelcome: () => {
        if (!Notification.isSupported()) return;
        showRetainedNotification(
          new Notification({ title: APP_DISPLAY_NAME, body: translate("notification.welcome") }),
        );
      },
    }),
  );
}

function notifyBackgroundStart(
  key: "notification.backgroundStartStopped" | "notification.backgroundStartFailed",
): void {
  if (!Notification.isSupported()) return;
  const translate = services?.language.translate ?? translateFor(resolveLocale("system", app.getLocale()));
  showRetainedNotification(new Notification({ title: APP_DISPLAY_NAME, body: translate(key) }));
}

function notifyBackgroundStartStopped(): void {
  notifyBackgroundStart("notification.backgroundStartStopped");
}

function haltServerStart(reason: StartHaltReason): Omit<StartHaltRecord, "version"> {
  const appVersion = app.getVersion();
  logger.error(
    `Marion Agent ${appVersion} stopped its start loop (${reason}). It starts again after an update or a restart of the server or of the service.`,
  );
  const record = { reason, appVersion, haltedAt: Date.now() };
  writeStartHalt(app.getPath("userData"), record);
  startHaltExitCode = START_LOOP_EXIT_CODE;
  recordExit("start_loop");
  return record;
}

async function recoverFromStartLoop(): Promise<
  StartRecovery | "quit" | { halt: Omit<StartHaltRecord, "version"> } | null
> {
  if (!startAttempts?.loopDetected) return null;
  const summary = startAttempts.summary();
  if (backgroundMode.startedInBackground && !serverStartGuard) {
    logger.warn(
      `Marion Agent ${summary.appVersion} is in a start loop. The background start stops with a clean exit, so macOS does not start it again.`,
    );
    notifyBackgroundStartStopped();
    return "quit";
  }
  if (serverStartGuard) {
    if (previousStartHalt) {
      logger.warn(
        `Marion Agent ${summary.appVersion} is in a start loop. It stopped the loop before, so it tries again.`,
      );
      return null;
    }
    return { halt: haltServerStart("start_failed") };
  }
  logger.warn(`Marion Agent ${summary.appVersion} is in a start loop. Showing the recovery window.`);
  const databaseSchemaVersion = readDatabaseSchemaVersion(app.getPath("userData"));
  const previousRelease = compatiblePreviousRelease({
    summary,
    databaseSchemaVersion,
    appSchemaVersion: LATEST_SCHEMA_VERSION,
  });
  logger.info(
    `Recovery window: database schema ${databaseSchemaVersion ?? "unknown"}, last good version ${summary.lastGoodVersion ?? "none"} (schema ${summary.lastGoodSchemaVersion ?? "unknown"}), offered release: ${previousRelease ?? "latest"}.`,
  );
  const locale = resolveLocale("system", app.getLocale());
  const recovery = openStartRecoveryWindow({
    summary,
    previousRelease,
    locale,
    translate: translateFor(locale),
    iconPath: appIconPath,
    showWithoutFocus: windowsOpenInBackground(),
    stopsRenderer: forcedRendererStop === "recovery",
  });
  openStartRecovery = recovery;
  const choice = await recovery.choice;
  openStartRecovery = null;
  logger.info(`Recovery window choice: ${choice}.`);
  return choice === "quit" ? "quit" : recovery;
}

async function presentApplication(): Promise<void> {
  if (serverMode) return;
  if (!backgroundMode.inBackground)
    await ensureMacApplicationPresence(
      process.platform,
      (policy) => app.setActivationPolicy(policy),
      () => (windowsOpenInBackground() ? Promise.resolve() : (app.dock?.show() ?? Promise.resolve())),
    );
  if (process.platform === "linux" || (process.platform === "darwin" && app.isPackaged)) {
    if (!app.setAsDefaultProtocolClient(APP_URL_SCHEME)) {
      logger.warn(`Unable to register the ${APP_URL_SCHEME}:// scheme. MCP sign-in links will not open Marion Agent.`);
    }
  }
}

function forwardOwnerProfile(profile: OwnerProfile): void {
  for (const chatWindow of windows.getChatWindows()) sendToRenderer(chatWindow, IPC_ENDPOINTS.profile.changed, profile);
  const window = windowHolder.current;
  if (!window || window.isDestroyed()) return;
  sendToRenderer(window, IPC_ENDPOINTS.profile.changed, profile);
}

function acceptDeepLink(link: DeepLink): void {
  if (link.kind === "mcp-auth") {
    receiveMcpAuthorizationCode(link.state, link.code);
    return;
  }
  pendingDeepLink = link;
  const window = windowHolder.current;
  if (!window || window.isDestroyed() || !deepLinkReceiverReady) return;
  showMainWindow(window);
  if (sendDeepLink(window, link)) pendingDeepLink = null;
}

function sendDeepLink(window: BrowserWindow, link: RendererDeepLink): boolean {
  switch (link.kind) {
    case "plugin":
      return sendToRenderer(window, IPC_ENDPOINTS.plugins.openListing, link.slug);
  }
}

function takePendingDeepLink<Kind extends RendererDeepLink["kind"]>(
  kind: Kind,
): Extract<RendererDeepLink, { kind: Kind }> | null {
  deepLinkReceiverReady = true;
  const link = pendingDeepLink;
  if (!link || !isDeepLinkKind(link, kind)) return null;
  pendingDeepLink = null;
  return link;
}

function isDeepLinkKind<Kind extends RendererDeepLink["kind"]>(
  link: RendererDeepLink,
  kind: Kind,
): link is Extract<RendererDeepLink, { kind: Kind }> {
  return link.kind === kind;
}

function takeRendererDeepLink(link: DeepLink | null): RendererDeepLink | null {
  return link && link.kind !== "mcp-auth" ? link : null;
}

function receiveMcpAuthorizationCode(state: string, code: string): void {
  const elsewhere = services?.mcpOAuth.openedElsewhere(state) ?? false;
  if (!services?.mcpOAuth.receiveAuthorizationCode(state, code)) return;
  if (elsewhere) return;
  const window = windowHolder.current;
  if (window && !window.isDestroyed()) showMainWindow(window);
}

app.on("open-url", (event, url) => {
  const link = parseDeepLink(url);
  if (!link) return;
  event.preventDefault();
  acceptDeepLink(link);
});

if (!hasSingleInstanceLock) {
  logger.warn(singleInstanceExitMessage(singleInstanceOwnerPid(app.getPath("userData"))));
  process.exit(0);
} else {
  app.on("second-instance", (_event, argv) => {
    if (serverMode) return;
    const deepLink = findDeepLink(argv);
    if (isBackgroundLaunch(argv) && !deepLink) {
      logger.info("A background start found Marion Agent already running. Nothing changes.");
      return;
    }
    if (deepLink) acceptDeepLink(deepLink);
    if (openStartRecovery) {
      openStartRecovery.present();
      return;
    }
    const window = windowHolder.current;
    const hasMainWindow = Boolean(window && !window.isDestroyed());
    const response = secondLaunchResponse({
      quitting: isQuitting,
      hasMainWindow,
      started: services !== null,
    });
    if (response === "present" && window) showMainWindow(window);
    else if (response === "reopen") reopenMainWindow();
    else if (response === "ignore") openWhenStarted = true;
    else if (response === "relaunch" && !relaunchRequested) {
      relaunchRequested = true;
      const isLink = (value: string) => parseDeepLink(value) !== null;
      const link = argv.find(isLink);
      const args = currentRelaunchArguments().filter((value) => !isLink(value));
      relaunchApp(app, link ? [...args, link] : args);
    }
  });

  void app
    .whenReady()
    .then(async () => {
      performance.mark("marion:when-ready");
      replaceInvalidLinuxSystemLanguages();
      powerMonitor.on("suspend", () => runMarker?.suspend());
      powerMonitor.on("resume", () => runMarker?.resume());
      powerMonitor.on("shutdown", () => {
        runMarker?.osShutdown();
        startAttempts?.osShutdown();
      });
      if (process.platform === "darwin" && !dockShowsBundleIcon)
        app.dock?.setIcon(developmentWorktreeIcon() ?? appIconPath);
      if (!(await runCauseEffect(hostAllowsTenantLaunch()))) {
        app.quit();
        return;
      }
      await presentApplication();
      const recovery = await recoverFromStartLoop();
      if (recovery === "quit") {
        quitFor("quit");
        return;
      }
      if (recovery && "halt" in recovery) {
        app.quit();
        return;
      }
      if (forcedStartFailure === "crash") process.crash();
      if (forcedStartFailure === "hang") await new Promise<never>(() => {});
      const marionCodePorts = await allocateMarionCodePorts(
        join(app.getPath("userData"), MARION_CODE_PORTS_FILE),
      ).catch((error: unknown) => {
        logger.warn("Could not assign local ports for Marion Code.", toLogValue(error));
        return [];
      });
      configureContentSecurityPolicy(marionCodePorts);
      configureRendererPermissions();
      await Effect.runPromise(windows.restoreMainWindowBounds());
      if (process.platform === "darwin")
        setInitialWindowGlass(
          await runCauseEffect(readSavedTransparentWindow(join(app.getPath("userData"), APPEARANCE_PREFERENCE_FILE))),
        );
      const mainWindow = backgroundMode.startedInBackground || serverMode ? null : windows.openMainWindow();
      recovery?.close();

      const built = await createApplicationServices({
        windows,
        marionCodePorts,
        appIconPath,
        appVariant,
        filesHome: app.isPackaged ? homedir() : developmentFilesHome(app.getPath("userData")),
        systemTimezone,
        macHapticFeedback,
        teardown,
        forwardOwnerProfile,
        forwardBrowserDisplayState,
        forwardProviderRuntimeStatus,
        forwardVoiceModelStatus,
        forwardVoiceStreamTranscript,
        forwardSpeechModelStatus,
        forwardVoiceServerSettings,
        forwardWorkflowNotice,
        prepareForUpdateInstall,
        quitting: () => quitStarted,
        relaunchArguments: currentRelaunchArguments,
      });
      services = built;
      performance.mark("marion:services-built");
      placeWindowButtons(BrowserWindow.getAllWindows());
      if (app.isPackaged) {
        teardown.push(0, "app archive watch", watchAppArchive(process.resourcesPath, built.language.translate));
      }
      const {
        service,
        sidebarLayout,
        updater,
        dynamicIsland,
        agentDock,
        language,
        logoColor,
        appearance,
        interfaceSize,
        trace,
        appBehavior,
        modelDefaults,
      } = built;

      crashTrace = trace;
      setIpcCallObserver((call) => {
        trace.record({ kind: "ipc", ...call });
        perfTime(`ipc.invoke ${call.name}`, call.durationMs);
      });
      service.on("event", (event) => trace.observeAgentEvent(event));
      service.on("event", (event) => forwardAgentEvent("local", event));
      let webhookAgentIds = new Set(service.listAgents().map((agent) => agent.id));
      const onRoutineEvent = (event: AgentEvent): void => {
        switch (event.type) {
          case "routines-changed":
          case "channel-routines-changed":
          case "workflows-changed":
            built.eventsRuntime.syncRoutes({ all: false });
            return;
          case "agents-changed": {
            const previous = webhookAgentIds;
            webhookAgentIds = new Set(event.agents.map((agent) => agent.id));
            if ([...previous].some((id) => !webhookAgentIds.has(id))) built.eventsRuntime.syncRoutes({ all: false });
            return;
          }
          case "channels-changed":
            if (!service.routineRecords.ownerExists({ kind: "channel", id: event.channelId }))
              built.eventsRuntime.syncRoutes({ all: false });
            return;
        }
      };
      built.eventsRuntime.setAccountPrincipal(built.webhookPrincipal());
      service.on("event", onRoutineEvent);
      teardown.push(0, "event service listeners", () => {
        service.off("event", onRoutineEvent);
      });
      service.on("liveVoice", forwardVoiceLiveEvent);
      sidebarLayout.on("changed", (layout) => forwardAgentEvent("local", { type: "sidebar-layout-changed", layout }));
      built.sidebarPins.subscribe((key) => {
        if (key === OWNER_PIN_KEY)
          forwardAgentEvent("local", { type: "sidebar-pins-changed", ...built.sidebarPins.snapshot(OWNER_PIN_KEY) });
      });
      built.approvalAutomation.subscribe((preference) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.approvalAutomation, preference);
      });
      built.fullAccess.subscribe((preference) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.fullAccessPreference, preference);
      });
      built.agentMemoryLimit.subscribe((preference) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.agentMemoryLimitPreference, preference);
      });
      built.remoteChatContent.onChange(({ enabled }) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.hostAdmin.remoteChatContent, {
          serverId: LOCAL_SERVER_ID,
          enabled,
        });
      });
      built.agentNotificationLevels.subscribe((key) => {
        if (key === OWNER_NOTIFICATION_KEY)
          forwardAgentEvent("local", {
            type: "agent-notification-levels-changed",
            ...built.agentNotificationLevels.snapshot(OWNER_NOTIFICATION_KEY),
          });
      });
      built.githubConnector.onChanged(forwardGitHubConnectorStatus);
      built.linkAccount.onChanged(forwardLinkAccountStatus);
      built.onePasswordConnector.onChanged(forwardOnePasswordConnectorStatus);
      built.bitwardenConnector.onChanged(forwardBitwardenConnectorStatus);
      built.gmail.onChanged(forwardGmailConnectorStatus);
      built.passwordManagers.onChanged(forwardPasswordManagerStatus);
      built.vault.onChanged(forwardVaultState);
      updater.on("status", forwardUpdateStatus);
      const notifyReleaseReady = createReleaseReadyNotifier({
        store: built.releaseReadyNotice,
        show: (version) => {
          if (!built.notificationPreference.get().desktopNotifications || !Notification.isSupported()) return false;
          const notification = new Notification({
            title: APP_DISPLAY_NAME,
            body: language.translate("notification.updateReady", { version }),
          });
          notification.on("click", reopenMainWindow);
          showRetainedNotification(notification);
          return true;
        },
        onWriteFailed: (error) => logger.warn("Unable to save the update notice:", toLogValue(error)),
      });
      updater.on("status", (status) => void notifyReleaseReady(status));
      updater.on("status", (status) => {
        if (!shutdownStarted || status.errorCode !== "install_failed") return;
        logger.error("Marion Agent update install failed after shutdown preparation and will restart now.");
        app.relaunch({ args: currentRelaunchArguments() });
        exitAfterLogFlush();
      });
      built.requestedUpdate.on("preference", forwardUpdatePreference);
      if (!serverMode) updater.start();
      built.hostUpdateCoordinator.setStopHandler(async () => {
        await prepareForUpdateInstall(SHUTDOWN_DEADLINE_MS);
        app.quit();
      });
      registerIpcHandlers(built);
      if (!serverMode)
        void requestDesktopNotificationPermission(built.notificationPreference, language.translate).catch((error) =>
          logger.warn("Unable to ask for notification permission:", toLogValue(error)),
        );
      const rebuildApplicationMenu = () =>
        configureApplicationMenu(
          service,
          updater,
          interfaceSize,
          language.translate,
          () => windowHolder.current,
          workingAgents,
          quitGuard,
          quitOrStayInBackground,
          runsInBackground() ? () => quitCompletely("menu") : null,
        );
      rebuildApplicationMenu();
      backgroundTray = createBackgroundTray({
        icon: appIconColorImage ?? nativeImage.createFromPath(appIconPath),
        menuBarIcon: loadMenuBarIcon(),
        translate: language.translate,
        open: reopenMainWindow,
        quit: () => (runsInBackground() ? quitCompletely("tray") : quitFor("tray")),
        quitsCompletely: runsInBackground,
      });
      const tray = backgroundTray;
      const trayShown = () => !serverMode && appBehavior.keepRunningInBackground;
      tray.sync(trayShown());
      const unsubscribeBackgroundTray = appBehavior.subscribe(() => {
        tray.sync(trayShown());
        tray.relabel();
        rebuildApplicationMenu();
      });
      teardown.push(0, "background tray", () => {
        unsubscribeBackgroundTray();
        tray.destroy();
      });
      language.subscribe((preference) => {
        rebuildApplicationMenu();
        tray.relabel();
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.appLanguagePreference, preference);
        placeWindowButtons(BrowserWindow.getAllWindows());
      });
      applyAppIconColor(logoColor.preference.color, logoColor.chosen);
      logoColor.subscribe((preference) => {
        applyAppIconColor(preference.color, logoColor.chosen);
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.appLogoColorPreference, preference);
      });
      modelDefaults.subscribe((defaults) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.modelDefaults, defaults);
      });
      built.universalTeam.onMemories((snapshot) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.universalMemories, snapshot);
      });
      built.universalTeam.onSkills((snapshot) => {
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.universalSkills, snapshot);
      });
      setWindowAppearance(appearance.preference);
      appearance.subscribe((preference) => {
        setWindowAppearance(preference);
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.appAppearancePreference, preference);
      });
      interfaceSize.subscribe((preference) => {
        windows.applyInterfaceSize(interfaceSize.zoomFactor);
        broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.app.appInterfaceSizePreference, preference);
      });
      const startDynamicIsland = () =>
        runCauseEffect(dynamicIsland.initialize()).catch((error) =>
          logger.error("Unable to initialize Dynamic Island:", toLogValue(error)),
        );
      const reconcileDynamicIsland = () =>
        void Effect.runPromise(dynamicIsland.reconcileWindow()).catch((error) =>
          logger.error("Unable to reconcile Dynamic Island displays:", toLogValue(error)),
        );
      if (mainWindow) {
        await startDynamicIsland();
        reconcileDynamicIsland();
        await windows.loadRenderer(mainWindow);
      } else {
        logger.info("Background mode: the Dynamic Island starts when the window first opens.");
        let helperWindowsStarted = false;
        setBeforeMainWindowPresent(() => {
          void backgroundMode.enterForeground();
          if (helperWindowsStarted) return;
          helperWindowsStarted = true;
          void startDynamicIsland().then(reconcileDynamicIsland);
        });
      }
      performance.mark("marion:renderer-loaded");
      startAttempts?.finished();
      Effect.runFork(built.prewarmAgentDatabase);
      screen.on("display-added", reconcileDynamicIsland);
      screen.on("display-removed", reconcileDynamicIsland);
      screen.on("display-metrics-changed", reconcileDynamicIsland);
      powerMonitor.on("resume", reconcileDynamicIsland);
      const reconcileAgentDock = () =>
        void Effect.runPromise(agentDock.reconcileWindow()).catch((error) =>
          logger.error("Unable to place the agent dock:", toLogValue(error)),
        );
      screen.on("display-added", reconcileAgentDock);
      screen.on("display-removed", reconcileAgentDock);
      screen.on("display-metrics-changed", reconcileAgentDock);
      powerMonitor.on("resume", reconcileAgentDock);
      const routineWake = new RoutineWake({ routines: service, isOnline: () => net.isOnline() });
      powerMonitor.on("suspend", () => routineWake.suspend());
      powerMonitor.on("resume", () => routineWake.resume());
      teardown.push(0, "routine wake", () => routineWake.dispose());
      const webhookRelayResumed = () => {
        built.webhookRelay.wake();
        built.messagingGateways.wake();
      };
      powerMonitor.on("resume", webhookRelayResumed);
      powerMonitor.on("unlock-screen", webhookRelayResumed);
      teardown.push(0, "webhook relay wake", () => {
        powerMonitor.off("resume", webhookRelayResumed);
        powerMonitor.off("unlock-screen", webhookRelayResumed);
      });
      const outages = new OutageMonitor({
        isOnline: () => net.isOnline(),
        notify: (notice) => {
          if (notice.kind !== "offline") {
            built.webhookRelay.wake();
            built.messagingGateways.wake();
          }
          broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.marionLife.connectivity, notice);
        },
      });
      const outageChecks = setInterval(() => outages.check(), OUTAGE_CHECK_MS);
      outageChecks.unref?.();
      const outageSuspended = () => outages.suspended();
      const outageResumed = () => outages.resumed();
      powerMonitor.on("suspend", outageSuspended);
      powerMonitor.on("resume", outageResumed);
      service.on("failure", (failure) => outages.failedWith(failureGroup(failure.causeCode)));
      service.on("event", (event) => {
        if (event.type === "turn-completed" && event.status === "completed") outages.workResumed();
      });
      teardown.push(0, "outage monitor", () => {
        clearInterval(outageChecks);
        powerMonitor.off("suspend", outageSuspended);
        powerMonitor.off("resume", outageResumed);
      });
      const agentWork = new AgentWorkWatch({
        working: () => service.hasActiveWork().length > 0,
        changed: () => syncKeepAwake(),
        checkMs: AGENT_WORK_AWAKE_CHECK_MS,
        runtimeCheckMs: AGENT_WORK_RUNTIME_CHECK_MS,
      });
      const keepAwake = new KeepAwake({
        enabled: () => appBehavior.keepAwake,
        agentsWorking: () => agentWork.working,
        onBatteryToo: () => appBehavior.keepAwakeOnBattery,
        onBattery: () => powerMonitor.isOnBatteryPower(),
        start: () => powerSaveBlocker.start("prevent-app-suspension"),
        stop: (id) => powerSaveBlocker.stop(id),
        log: (message) => logger.info(message),
      });
      const syncKeepAwake = () => keepAwake.sync();
      agentWork.start();
      service.on("event", (event) => agentWork.observe(event.type));
      syncKeepAwake();
      const unsubscribeKeepAwake = appBehavior.subscribe(syncKeepAwake);
      powerMonitor.on("on-ac", syncKeepAwake);
      powerMonitor.on("on-battery", syncKeepAwake);
      teardown.push(0, "keep awake", () => {
        agentWork.dispose();
        unsubscribeKeepAwake();
        powerMonitor.off("on-ac", syncKeepAwake);
        powerMonitor.off("on-battery", syncKeepAwake);
        keepAwake.dispose();
      });
      void runCauseEffect(built.agentInitialization.start()).catch((error) => {
        logger.error("Unable to initialize the local agent backend:", toLogValue(error));
      });

      app.on("activate", () => {
        const window = windowHolder.current;
        if (window && !window.isDestroyed()) {
          showMainWindow(window);
          return;
        }
        reopenMainWindow();
      });
      if (openWhenStarted) reopenMainWindow();
    })
    .catch((error) => {
      if (shutdownStarted) {
        logger.warn("The quit stopped the start:", toLogValue(error));
        return;
      }
      const message = (error instanceof Error ? error.message : String(error)).replace(/[^\P{Cc}\n\t]/gu, "�");
      logger.error("Marion Agent failed to start:", toLogValue(error));
      if (!(error instanceof NewerDatabaseError)) startAttempts?.failed("error");
      if (serverStartGuard) {
        const reason = startHaltReason(error);
        if (reason !== "newer_database" && !startAttempts?.failureLimitReached) {
          app.quit();
          return;
        }
        haltServerStart(reason);
        void teardown
          .runAll()
          .then(() => app.quit())
          .catch((teardownError) => {
            logger.error("The teardown before the safe mode failed:", toLogValue(teardownError));
            app.quit();
          });
        return;
      }
      if (backgroundMode.startedInBackground) {
        notifyBackgroundStart("notification.backgroundStartFailed");
        app.quit();
        return;
      }
      const locale = services?.language.locale ?? resolveLocale("system", app.getLocale());
      const translate = services?.language.translate ?? translateFor(locale);
      if (error instanceof NewerDatabaseError) {
        recoverFromNewerDatabase({
          window: windowHolder.current,
          translate,
          beforeInstall: prepareForUpdateInstall,
          loopVersion: startAttempts?.summary().loopVersion ?? null,
        }).catch((recoveryError) => {
          logger.error("The update over newer data failed:", toLogValue(recoveryError));
          app.quit();
        });
        return;
      }
      dialog.showErrorBox(
        translate("startup.failedTitle"),
        translate("startup.failedBody", { message: localizeSourceText(message, locale) }),
      );
      app.quit();
    });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !serverMode) app.quit();
});

app.on("before-quit", (event) => {
  hideExceptionErrorBox();
  isQuitting = true;
  quitStarted = true;
  if (shutdownDone) return;
  event.preventDefault();
  if (shutdownStarted) return;
  void prepareForShutdown().finally(() => (startHaltExitCode === null ? app.quit() : exitAfterLogFlush()));
});

function loadMenuBarIcon(): NativeImage | null {
  if (process.platform !== "darwin") return null;
  const icon = nativeImage.createFromPath(
    resolveMenuBarIconPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sourceRoot: resolve(__dirname, "../.."),
    }),
  );
  if (!icon.isEmpty()) return icon;
  logger.warn("The menu bar icon is missing.");
  return null;
}

function reopenMainWindow(): void {
  if (serverMode) return;
  void windows
    .ensureMainWindow()
    .then(showMainWindow)
    .catch((error) => logger.error("Unable to open the main window:", toLogValue(error)));
}

const SHUTDOWN_DEADLINE_MS = 30_000;

function forceExitAfterShutdownDeadline(deadlineMs: number): void {
  setTimeout(() => {
    logger.error(`Marion Agent did not quit within ${deadlineMs} ms and will exit now.`);
    runMarker?.quitTimedOut();
    exitAfterLogFlush();
  }, deadlineMs);
}

const LOG_FLUSH_DEADLINE_MS = 2_000;

function currentRelaunchArguments(): string[] {
  return relaunchArguments(process.argv, process.platform === "darwin" && backgroundMode.inBackground);
}

function exitAfterLogFlush(): void {
  void Effect.runPromise(
    Effect.all([flushMainLog(), services ? services.updater.flushLog() : Effect.void], {
      concurrency: "unbounded",
    }).pipe(Effect.timeoutOption(LOG_FLUSH_DEADLINE_MS)),
  ).finally(() => app.exit(startHaltExitCode ?? 0));
}

async function prepareForUpdateInstall(deadlineMs = UPDATE_INSTALL_TIMEOUT_MS): Promise<void> {
  recordExit("update");
  try {
    rememberUpdateRelaunch(app.getPath("userData"), backgroundMode.inBackground, Date.now());
    if (backgroundMode.inBackground) logger.info("The update starts Marion Agent again in the background.");
  } catch (error) {
    logger.warn("The background start after the update was not saved.", toLogValue(error));
  }
  if (services) await runCauseEffect(services.browser.flushPersistentStorage());
  await prepareForShutdown(deadlineMs);
}

async function prepareForShutdown(deadlineMs = SHUTDOWN_DEADLINE_MS): Promise<void> {
  if (shutdownStarted) return;
  recordExit("quit");
  shutdownStarted = true;
  isQuitting = true;
  hideExceptionErrorBox();
  forceExitAfterShutdownDeadline(deadlineMs);
  try {
    if (services) Effect.runFork(services.updater.stop());
    await runCauseEffect(windows.flushMainWindowBounds()).catch((error) =>
      logger.error("Unable to save the main window position:", toLogValue(error)),
    );
    session.defaultSession.flushStorageData();
    hideWindowsForQuit();
    services?.dynamicIsland.destroy();
    services?.agentDock.destroy();
    macHapticFeedback.destroy();
    await teardown.runAll();
    runMarker?.clean();
  } finally {
    shutdownDone = true;
  }
}
