import type { AppInfo } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Bell,
  Brain,
  CircleArrowDown,
  Cpu,
  FileInput,
  Keyboard,
  Laptop,
  Mic,
  Monitor,
  MousePointer2,
  Palette,
  PanelRight,
  PanelTop,
  Plug,
  Power,
  Settings,
  Smartphone,
  Sparkles,
  UserRound,
} from "@marion/ui";
import { SHORTCUT_COMMANDS, SHORTCUT_TITLES } from "@marion/ui/features/settings/keyboard-shortcuts";

export type SettingsTab =
  | "general"
  | "models"
  | "team"
  | "connections"
  | "phone"
  | "computers"
  | "appearance"
  | "app-behavior"
  | "notifications"
  | "voice"
  | "keyboard"
  | "dynamic-island"
  | "agent-dock"
  | "computer-use"
  | "linux-computer"
  | "import"
  | "learning"
  | "profile"
  | "updates";

type SettingsRow = {
  titleKey: AppTextKey;
  descriptionKey?: AppTextKey;
  macOS?: boolean;
};

export function settingsRowShown(
  row: { macOS?: boolean | undefined },
  platform: AppInfo["platform"] | undefined,
): boolean {
  return row.macOS === undefined || row.macOS === (platform === "darwin");
}

type SettingsNavItem = {
  value: SettingsTab;
  titleKey: AppTextKey;
  descriptionKey: AppTextKey;
  icon: typeof Settings;
  group?: AppTextKey;
  rows: ReadonlyArray<SettingsRow>;
};

export const navItems: ReadonlyArray<SettingsNavItem> = [
  {
    value: "general",
    titleKey: "settings.tab.general.title",
    descriptionKey: "settings.tab.general.description",
    icon: Settings,
    rows: [
      { titleKey: "settings.fullAccess.title", descriptionKey: "settings.fullAccess.description" },
      { titleKey: "settings.memoryPause.title", descriptionKey: "settings.memoryPause.description" },
      { titleKey: "settings.macAccess.title", descriptionKey: "settings.macAccess.description" },
      { titleKey: "settings.macHealth.title", descriptionKey: "settings.macHealth.notChecked" },
      { titleKey: "settings.localSigning.title", descriptionKey: "settings.localSigning.description" },
      { titleKey: "settings.sendShortcut.title", descriptionKey: "settings.sendShortcut.description" },
      { titleKey: "sidebar.order.title", descriptionKey: "settings.chatOrder.description" },
      { titleKey: "settings.showAgentSteps.title", descriptionKey: "settings.showAgentSteps.description" },
      {
        titleKey: "settings.compactMessageActions.title",
        descriptionKey: "settings.compactMessageActions.description",
      },
      { titleKey: "settings.externalLinks.title", descriptionKey: "settings.externalLinks.description" },
    ],
  },
  {
    value: "models",
    titleKey: "settings.tab.models.title",
    descriptionKey: "settings.tab.models.description",
    icon: Cpu,
    rows: [
      {
        titleKey: "settings.models.defaultProvider.title",
        descriptionKey: "settings.models.defaultProvider.description",
      },
      { titleKey: "settings.models.quotaFallback.title", descriptionKey: "settings.models.quotaFallback.description" },
    ],
  },
  {
    value: "team",
    titleKey: "settings.tab.team.title",
    descriptionKey: "settings.tab.team.description",
    icon: Brain,
    rows: [
      { titleKey: "settings.team.memories.title", descriptionKey: "settings.team.memories.rowDescription" },
      { titleKey: "settings.team.skills.title", descriptionKey: "settings.team.skills.rowDescription" },
    ],
  },
  {
    value: "connections",
    titleKey: "settings.tab.connections.title",
    descriptionKey: "settings.tab.connections.description",
    icon: Plug,
    rows: [
      {
        titleKey: "settings.connections.marionLife.key.title",
        descriptionKey: "settings.connections.marionLife.key.description",
      },
      {
        titleKey: "settings.connections.marionLife.enabled.title",
        descriptionKey: "settings.connections.marionLife.enabled.description",
      },
      {
        titleKey: "settings.connections.marionLife.outbox.title",
        descriptionKey: "settings.connections.marionLife.outbox.description",
      },
      { titleKey: "settings.connections.composio.title", descriptionKey: "settings.connections.composio.description" },
      {
        titleKey: "settings.connections.webhookRelay.title",
        descriptionKey: "settings.connections.webhookRelay.description",
      },
      {
        titleKey: "settings.connections.messaging.title",
        descriptionKey: "settings.connections.messaging.description",
      },
    ],
  },
  {
    value: "phone",
    titleKey: "settings.tab.phone.title",
    descriptionKey: "settings.tab.phone.description",
    icon: Smartphone,
    rows: [
      {
        titleKey: "settings.connections.phoneAccess.title",
        descriptionKey: "settings.connections.phoneAccess.description",
      },
    ],
  },
  {
    value: "computers",
    titleKey: "settings.tab.computers.title",
    descriptionKey: "settings.tab.computers.description",
    icon: Laptop,
    rows: [{ titleKey: "server.computers.title", descriptionKey: "server.computers.description" }],
  },
  {
    value: "learning",
    titleKey: "settings.tab.learning.title",
    descriptionKey: "settings.tab.learning.description",
    icon: Sparkles,
    rows: [
      { titleKey: "settings.learning.enabled.title", descriptionKey: "settings.learning.enabled.description" },
      {
        titleKey: "settings.learning.learnEveryTurn.title",
        descriptionKey: "settings.learning.learnEveryTurn.description",
      },
      {
        titleKey: "settings.learning.consolidation.title",
        descriptionKey: "settings.learning.consolidation.description",
      },
    ],
  },
  {
    value: "import",
    titleKey: "settings.tab.import.title",
    descriptionKey: "settings.tab.import.description",
    icon: FileInput,
    rows: [{ titleKey: "settings.import.marion.title", descriptionKey: "settings.import.marion.description" }],
  },
  {
    value: "appearance",
    titleKey: "settings.appearance.title",
    descriptionKey: "settings.tab.appearance.description",
    icon: Palette,
    rows: [
      { titleKey: "settings.appearance.theme.title", descriptionKey: "settings.appearance.theme.description" },
      {
        titleKey: "settings.appearance.transparentWindow.title",
        descriptionKey: "settings.appearance.transparentWindow.description",
        macOS: true,
      },
      { titleKey: "settings.logoColor.title", descriptionKey: "settings.logoColor.description" },
      { titleKey: "settings.chatColor.title", descriptionKey: "settings.chatColor.description" },
      { titleKey: "settings.bubbleStyle.title", descriptionKey: "settings.bubbleStyle.description" },
      { titleKey: "settings.chatColors.ownBubble.title", descriptionKey: "settings.chatColors.ownBubble.description" },
      { titleKey: "settings.chatColors.ownText.title", descriptionKey: "settings.chatColors.ownText.description" },
      {
        titleKey: "settings.chatColors.agentBubble.title",
        descriptionKey: "settings.chatColors.agentBubble.description",
      },
      { titleKey: "settings.chatColors.agentText.title", descriptionKey: "settings.chatColors.agentText.description" },
      { titleKey: "settings.chatBackground.title", descriptionKey: "settings.chatBackground.description" },
      { titleKey: "settings.chatBackdrop.title", descriptionKey: "settings.chatBackdrop.description" },
      { titleKey: "settings.interfaceSize.title", descriptionKey: "settings.interfaceSize.description" },
      { titleKey: "settings.interfaceFont.title", descriptionKey: "settings.interfaceFont.description" },
      { titleKey: "settings.codeFont.title", descriptionKey: "settings.codeFont.description" },
      { titleKey: "settings.backgroundBlur.title", descriptionKey: "settings.backgroundBlur.description" },
      { titleKey: "settings.movingFaces.title", descriptionKey: "settings.movingFaces.description" },
      { titleKey: "settings.startupAnimation.title", descriptionKey: "settings.startupAnimation.description" },
    ],
  },
  {
    value: "notifications",
    titleKey: "settings.tab.notifications.title",
    descriptionKey: "settings.tab.notifications.description",
    icon: Bell,
    rows: [
      { titleKey: "settings.notifications.whatYouHear" },
      { titleKey: "settings.desktopNotifications.title", descriptionKey: "settings.desktopNotifications.description" },
      { titleKey: "settings.notificationPreview.title", descriptionKey: "settings.notificationPreview.description" },
      { titleKey: "settings.testNotification.title", descriptionKey: "settings.testNotification.description" },
      { titleKey: "settings.taskSound.title", descriptionKey: "settings.taskSound.description" },
      { titleKey: "settings.soundFeedback.title", descriptionKey: "settings.soundFeedback.description" },
    ],
  },
  {
    value: "voice",
    titleKey: "settings.tab.voice.title",
    descriptionKey: "settings.tab.voice.description",
    icon: Mic,
    rows: [
      { titleKey: "settings.voice.dictation.section" },
      { titleKey: "settings.voice.language.section", descriptionKey: "settings.voice.language.description" },
      { titleKey: "settings.voice.pause.title", descriptionKey: "settings.voice.pause.description" },
      {
        titleKey: "settings.voice.dictationShortcut.title",
        descriptionKey: "settings.voice.dictationShortcut.description",
      },
      {
        titleKey: "settings.voice.speech.readReplies.title",
        descriptionKey: "settings.voice.speech.readReplies.description",
      },
      { titleKey: "settings.voice.speech.voice.title" },
      { titleKey: "settings.voice.speech.speed.title" },
      { titleKey: "settings.voice.talkKey.title", descriptionKey: "settings.voice.talkKey.description" },
      {
        titleKey: "settings.voice.speech.codexLive.title",
        descriptionKey: "settings.voice.speech.codexLive.description",
      },
    ],
  },
  {
    value: "keyboard",
    titleKey: "settings.tab.keyboard.title",
    descriptionKey: "settings.tab.keyboard.description",
    icon: Keyboard,
    rows: SHORTCUT_COMMANDS.map((command) => ({ titleKey: SHORTCUT_TITLES[command] })),
  },
  {
    value: "profile",
    titleKey: "settings.tab.profile.title",
    descriptionKey: "settings.tab.profile.description",
    icon: UserRound,
    group: "settings.sections.group.account",
    rows: [
      { titleKey: "settings.profile.email.title", descriptionKey: "settings.profile.email.description" },
      { titleKey: "settings.profile.sessions.title", descriptionKey: "settings.profile.sessions.description" },
    ],
  },
  {
    value: "app-behavior",
    titleKey: "settings.appBehavior.title",
    descriptionKey: "settings.tab.appBehavior.description",
    icon: Power,
    group: "settings.sections.group.thisComputer",
    rows: [
      { titleKey: "settings.launchAtLogin.title", descriptionKey: "settings.launchAtLogin.description" },
      {
        titleKey: "settings.backgroundService.title",
        descriptionKey: "settings.backgroundService.description",
        macOS: true,
      },
      { titleKey: "settings.restoreWorkspace.title", descriptionKey: "settings.restoreWorkspace.description" },
      { titleKey: "settings.quitGuard.title", descriptionKey: "settings.quitGuard.description", macOS: true },
      { titleKey: "settings.keepRunning.title", descriptionKey: "settings.keepRunning.description", macOS: false },
      { titleKey: "settings.menuBar.title", descriptionKey: "settings.menuBar.description", macOS: true },
      { titleKey: "settings.keepAwake.title", descriptionKey: "settings.keepAwake.description" },
      { titleKey: "settings.keepAwakeOnBattery.title", descriptionKey: "settings.keepAwakeOnBattery.description" },
      {
        titleKey: "settings.wakeForRoutines.title",
        descriptionKey: "settings.wakeForRoutines.description",
        macOS: true,
      },
    ],
  },
  {
    value: "dynamic-island",
    titleKey: "settings.tab.dynamicIsland.title",
    descriptionKey: "settings.tab.dynamicIsland.description",
    icon: PanelTop,
    group: "settings.sections.group.thisComputer",
    rows: [
      { titleKey: "settings.notch.show.title", descriptionKey: "settings.notch.show.description", macOS: true },
      {
        titleKey: "settings.notch.show.titleTopOfScreen",
        descriptionKey: "settings.notch.show.description",
        macOS: false,
      },
      { titleKey: "settings.notch.idle.title", descriptionKey: "settings.notch.idle.description" },
      { titleKey: "settings.notch.displays.title", descriptionKey: "settings.notch.displays.description" },
      { titleKey: "settings.notch.haptics.title", descriptionKey: "settings.notch.haptics.description", macOS: true },
      { titleKey: "settings.notch.size.title", descriptionKey: "settings.notch.size.description" },
    ],
  },
  {
    value: "agent-dock",
    titleKey: "settings.tab.agentDock.title",
    descriptionKey: "settings.tab.agentDock.description",
    icon: PanelRight,
    group: "settings.sections.group.thisComputer",
    rows: [
      { titleKey: "settings.agentDock.show.title", descriptionKey: "settings.agentDock.show.description" },
      { titleKey: "settings.agentDock.placement.title", descriptionKey: "settings.agentDock.placement.description" },
      { titleKey: "settings.agentDock.display.title", descriptionKey: "settings.agentDock.display.description" },
      { titleKey: "settings.agentDock.size.title", descriptionKey: "settings.agentDock.size.description" },
      { titleKey: "settings.agentDock.agents.title" },
    ],
  },
  {
    value: "computer-use",
    titleKey: "settings.tab.computerUse.title",
    descriptionKey: "settings.tab.computerUse.description",
    icon: MousePointer2,
    group: "settings.sections.group.thisComputer",
    rows: [{ titleKey: "computerUse.permissions.title", descriptionKey: "computerUse.permissions.description" }],
  },
  {
    value: "linux-computer",
    titleKey: "settings.tab.linuxComputer.title",
    descriptionKey: "settings.tab.linuxComputer.description",
    icon: Monitor,
    group: "settings.sections.group.thisComputer",
    rows: [
      { titleKey: "settings.linuxComputer.docker.title" },
      { titleKey: "settings.linuxComputer.image.title" },
      { titleKey: "settings.linuxComputer.about.title", descriptionKey: "settings.linuxComputer.about.description" },
    ],
  },
  {
    value: "updates",
    titleKey: "settings.tab.updates.title",
    descriptionKey: "settings.tab.updates.description",
    icon: CircleArrowDown,
    group: "settings.sections.group.thisComputer",
    rows: [
      { titleKey: "update.whatsNew.title", descriptionKey: "update.whatsNew.description" },
      { titleKey: "settings.updates.track.title", descriptionKey: "settings.updates.track.description" },
      { titleKey: "settings.updates.idleRestart.title" },
      { titleKey: "settings.updates.autoDownload.title", descriptionKey: "settings.updates.autoDownload.description" },
      { titleKey: "settings.updates.autoInstall.title", descriptionKey: "settings.updates.autoInstall.description" },
      {
        titleKey: "settings.updates.autoUpdateProviders.title",
        descriptionKey: "settings.updates.autoUpdateProviders.description",
      },
      { titleKey: "settings.updates.managed.title", descriptionKey: "settings.updates.managed.description" },
    ],
  },
];

export function navItem(tab: SettingsTab): SettingsNavItem {
  const found = navItems.find((item) => item.value === tab);
  if (!found) throw new Error(`Unknown settings tab: ${tab}`);
  return found;
}

export function settingsTabShown(
  tab: SettingsTab,
  window: { platform: AppInfo["platform"] | undefined; chatWindow: boolean },
): boolean {
  if (tab === "dynamic-island") return dynamicIslandSettingsShown(window.platform, window.chatWindow);
  if (tab === "agent-dock") return window.platform !== undefined && !window.chatWindow;
  return true;
}

export function dynamicIslandSettingsShown(platform: AppInfo["platform"] | undefined, chatWindow: boolean): boolean {
  return platform !== undefined && !chatWindow;
}
