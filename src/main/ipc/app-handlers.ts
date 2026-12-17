import { CHROME_EXTENSION_URL } from "@marion/contracts/browser-extension";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AppInfo,
  type AppSetupState,
  type AppVariant,
  type ChatWindowTarget,
  type ExternalDestination,
  type ExternalLinkBrowser,
  externalLinkAppName,
  GROK_BOT_EXPORT_URL,
  UNIVERSAL_SKILL_LIMIT,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { app, type BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { version as developmentVersion } from "../../../package.json";
import type { AgentService } from "../../backend/agent-service";
import type { BrowserHost } from "../../backend/browser-host";
import type { MailboxStore } from "../../backend/mailbox-store";
import type { AgentDefaultsPreferenceStore } from "../agent-defaults-preference-store";
import type { AgentMemoryLimitSetting } from "../agent-memory-limit-preference-store";
import type { AppBehaviorService } from "../app-behavior-service";
import type { AppearanceService } from "../appearance-service";
import type { ApprovalAutomation } from "../approval-automation-store";
import { LOGIN_ITEMS_SETTINGS_URL } from "../background-service";
import type { BusyMessageModePreferenceStore } from "../busy-message-mode-preference-store";
import type { ExternalLinkOpener, ExternalLinkPreferenceStore } from "../external-link-opener";
import type { FullAccessPreferenceStore } from "../full-access-preference-store";
import { listInstalledFonts } from "../installed-fonts";
import type { InterfaceSizeService } from "../interface-size-service";
import type { LanguageService } from "../language-service";
import { aboveAppsScreenSupport } from "../linux-wayland-output";
import type { LogoColorService } from "../logo-color-service";
import {
  MAC_AUTOMATION_SETTINGS_URL,
  MAC_FILES_AND_FOLDERS_SETTINGS_URL,
  MAC_FULL_DISK_ACCESS_SETTINGS_URL,
  MAC_MICROPHONE_SETTINGS_URL,
  MAC_PERMISSION_URLS,
} from "../mac-permission-urls";
import { exportDiagnostics, exportMarionData } from "../maintenance-service";
import { readSetupState, writeSetupState } from "../setup-store";
import { systemHourCycle } from "../system-hour-cycle";
import type { UpdateService } from "../update-service";
import {
  parseAppAppearancePreference,
  parseAppBehaviorPreferenceChange,
  parseAppInterfaceSizePreference,
  parseAppLanguagePreference,
  parseAppLogoColorPreference,
  parseChatWindowTarget,
  parseExternalDestination,
  parseExternalLinkPreference,
  parseFullAccessPreference,
  parseModelDefaultsChange,
  parseRendererTimingReport,
  parseSetup,
  parseUniversalMemoryChange,
  parseUniversalSkillChange,
} from "./app-inputs";
import { stringPayload } from "./validation";

const EXTERNAL_DESTINATIONS: Record<ExternalDestination, string> = {
  "agent-setup": "https://github.com/henlyfilms/Marion-Agent-New/blob/main/docs/TROUBLESHOOTING.md",
  "opencode-install": "https://opencode.ai/docs/",
  "opencode-auth": "https://opencode.ai/auth",
  "claude-install": "https://code.claude.com/docs",
  "hermes-install": "https://hermes-agent.nousresearch.com/docs/getting-started/installation",
  "grok-bot-export": GROK_BOT_EXPORT_URL,
  "chrome-extension": CHROME_EXTENSION_URL,
  "mac-screen-recording": MAC_PERMISSION_URLS["screen-recording"],
  "mac-microphone": MAC_MICROPHONE_SETTINGS_URL,
  "mac-accessibility": MAC_PERMISSION_URLS.accessibility,
  "mac-automation": MAC_AUTOMATION_SETTINGS_URL,
  "mac-full-disk-access": MAC_FULL_DISK_ACCESS_SETTINGS_URL,
  "mac-files-and-folders": MAC_FILES_AND_FOLDERS_SETTINGS_URL,
  "webhook-relay-guide": "https://github.com/henlyfilms/Marion-Agent-New/blob/main/docs/webhooks.md",
};

import { universalMemoryRefusalText } from "../../backend/agent/universal-team-tools";
import { runCauseEffect } from "../../backend/effect-boundary";
import { openHttpLink } from "../message-link-relay";
import type { ResourceMonitor } from "../resource-monitor";
import type { TraceFile } from "../trace-file";
import type { UniversalTeamPreferenceStore } from "../universal-team-preference-store";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

export interface AppIpcDependencies {
  service: AgentService;
  mailbox: MailboxStore;
  browser: BrowserHost;
  updater: UpdateService;
  setupFile: string;
  approvalAutomation: ApprovalAutomation;
  fullAccess: FullAccessPreferenceStore;
  busyMessageMode: BusyMessageModePreferenceStore;
  agentDefaults: AgentDefaultsPreferenceStore;
  agentMemoryLimit: AgentMemoryLimitSetting;
  externalLinkPreference: ExternalLinkPreferenceStore;
  externalLinks: ExternalLinkOpener;
  openLink: (url: string) => Promise<void>;
  openSystemSettings: (url: string) => Promise<void>;
  appBehavior: AppBehaviorService;
  language: LanguageService;
  logoColor: LogoColorService;
  appearance: AppearanceService;
  interfaceSize: InterfaceSizeService;
  initializeAgent: () => Promise<void>;
  appVariant: AppVariant;
  dynamicIslandAvailable: boolean;
  getMainWindow: () => BrowserWindow | null;
  openChatWindow: (target: ChatWindowTarget) => void;
  chatWindowTargets: () => ChatWindowTarget[];
  readerMemberId: () => string | null;
  trace: TraceFile;
  resources: ResourceMonitor;
  universalTeam: UniversalTeamPreferenceStore;
}

export function appIpcHandlers({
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
  openSystemSettings,
  appBehavior,
  language,
  logoColor,
  appearance,
  interfaceSize,
  initializeAgent,
  appVariant,
  dynamicIslandAvailable,
  getMainWindow,
  openChatWindow,
  chatWindowTargets,
  readerMemberId,
  trace,
  resources,
  universalTeam,
}: AppIpcDependencies): Pick<IpcGroupHandlers, "app" | "maintenance"> {
  return {
    app: {
      getAppInfo: handler((): AppInfo => {
        const platform = process.platform;
        if (platform !== "darwin" && platform !== "win32" && platform !== "linux") {
          throw new Error(`Unsupported desktop platform: ${platform}`);
        }
        const version = app.isPackaged ? app.getVersion() : developmentVersion;
        const softwareRendering = !app.getGPUFeatureStatus().gpu_compositing.startsWith("enabled");
        const hourCycle = systemHourCycle();
        const aboveAppsSupport = aboveAppsScreenSupport();
        return {
          name: app.getName(),
          version,
          platform,
          variant: appVariant,
          ...(softwareRendering ? { softwareRendering } : {}),
          ...(hourCycle ? { hourCycle } : {}),
          ...(aboveAppsSupport ? { aboveAppsSupport } : {}),
          ...(dynamicIslandAvailable ? {} : { dynamicIslandUnavailable: true }),
        };
      }),
      getSetupState: handler(() => runCauseEffect(readSetupState(setupFile))),
      reportRendererTiming: payloadHandler(parseRendererTimingReport, (report) => {
        resources.observeRendererTiming(report);
      }),
      getApprovalAutomation: handler(() => approvalAutomation.current()),
      getFullAccessPreference: handler(() => fullAccess.get()),
      setFullAccessPreference: payloadHandler(parseFullAccessPreference, (preference) =>
        runCauseEffect(fullAccess.set(preference)),
      ),
      getBusyMessageModePreference: handler(() => busyMessageMode.get()),
      getAgentDefaults: handler(() => agentDefaults.get()),
      getModelDefaults: handler(() => service.modelDefaults()),
      setModelDefaults: payloadHandler(parseModelDefaultsChange, (change) =>
        runCauseEffect(service.setModelDefaults(change)),
      ),
      getUniversalMemories: handler(() => universalTeam.memoriesSnapshot()),
      changeUniversalMemories: payloadHandler(parseUniversalMemoryChange, async (change) => {
        const edit = await runCauseEffect(universalTeam.changeMemory(change, { byOwner: true }));
        if (!edit.ok) throw new Error(universalMemoryRefusalText(edit.refusal));
        return universalTeam.memoriesSnapshot();
      }),
      getUniversalSkills: handler(() => universalTeam.skillsSnapshot()),
      setUniversalSkill: payloadHandler(parseUniversalSkillChange, async (change) => {
        const result = await runCauseEffect(universalTeam.setSkill(change));
        if ("refusal" in result)
          throw new Error(sourceText("error.backend.universalSkillFull", { limit: UNIVERSAL_SKILL_LIMIT }));
        return result;
      }),
      getAgentMemoryLimitPreference: handler(() => agentMemoryLimit.get()),
      getAppBehaviorPreference: handler(() => runCauseEffect(appBehavior.get())),
      setAppBehaviorPreference: payloadHandler(parseAppBehaviorPreferenceChange, (parsed) =>
        runCauseEffect(appBehavior.set(parsed)),
      ),
      openLoginItemsSettings: handler(() => openSystemSettings(LOGIN_ITEMS_SETTINGS_URL)),
      getAppLanguagePreference: handler(() => language.preference),
      setAppLanguagePreference: payloadHandler(parseAppLanguagePreference, (parsed) =>
        runCauseEffect(language.set(parsed)),
      ),
      getAppLogoColorPreference: handler(() => logoColor.preference),
      setAppLogoColorPreference: payloadHandler(parseAppLogoColorPreference, (parsed) =>
        runCauseEffect(logoColor.set(parsed)),
      ),
      getAppAppearancePreference: handler(() => appearance.preference),
      setAppAppearancePreference: payloadHandler(parseAppAppearancePreference, (parsed) =>
        runCauseEffect(appearance.set(parsed)),
      ),
      listInstalledFonts: handler(() => runCauseEffect(listInstalledFonts())),
      getAppInterfaceSizePreference: handler(() => interfaceSize.preference),
      setAppInterfaceSizePreference: payloadHandler(parseAppInterfaceSizePreference, (parsed) =>
        runCauseEffect(interfaceSize.set(parsed)),
      ),
      saveSetup: payloadHandler(parseSetup, async (input): Promise<AppSetupState> => {
        const state = await runCauseEffect(writeSetupState(setupFile, input));
        await runCauseEffect(service.setPreferredProvider(input.preferredProvider, input.preferredModel));
        await initializeAgent();
        return state;
      }),
      openExternal: payloadHandler(parseExternalDestination, (parsed) => {
        return openLink(EXTERNAL_DESTINATIONS[parsed]);
      }),
      getSentMessageStats: handler(() => service.readSentMessageStats()),
      getReaderMemberId: handler(readerMemberId),
      openUrl: payloadHandler(stringPayload("URL", INPUT_LIMITS.browserUrl), (url) => openHttpLink(url, openLink)),
      getExternalLinkPreference: handler(() => externalLinkPreference.get()),
      setExternalLinkPreference: payloadHandler(parseExternalLinkPreference, (parsed) =>
        runCauseEffect(externalLinkPreference.set(parsed)),
      ),
      listExternalLinkBrowsers: handler(() => runCauseEffect(externalLinks.listBrowsers())),
      chooseExternalLinkApp: handler(async (): Promise<ExternalLinkBrowser | null> => {
        const mainWindow = getMainWindow();
        const options: OpenDialogOptions = {
          title: language.translate("dialog.chooseExternalLinkApp"),
          properties: ["openFile"],
          ...(process.platform === "darwin"
            ? {
                defaultPath: "/Applications",
                filters: [{ name: language.translate("dialog.filter.applications"), extensions: ["app"] }],
              }
            : {}),
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        const path = result.canceled ? undefined : result.filePaths[0];
        return path ? { name: externalLinkAppName(path), path } : null;
      }),
      openChatWindow: payloadHandler(parseChatWindowTarget, openChatWindow),
      getChatWindows: handler(chatWindowTargets),
    },
    maintenance: {
      exportData: handler(() =>
        runCauseEffect(
          exportMarionData({ service, mailbox, parentWindow: getMainWindow(), translate: language.translate }),
        ),
      ),
      exportDiagnostics: handler(() =>
        runCauseEffect(
          exportDiagnostics({
            service,
            browser,
            updater,
            trace,
            resources,
            parentWindow: getMainWindow(),
            translate: language.translate,
          }),
        ),
      ),
    },
  };
}
