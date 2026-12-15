import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface AppPort {
  getAppInfo: MarionDesktopApi["getAppInfo"];
  getAppAppearancePreference: MarionDesktopApi["getAppAppearancePreference"];
  getAppInterfaceSizePreference: MarionDesktopApi["getAppInterfaceSizePreference"];
  getAppLanguagePreference: MarionDesktopApi["getAppLanguagePreference"];
  getAppLogoColorPreference: MarionDesktopApi["getAppLogoColorPreference"];
  listInstalledFonts: MarionDesktopApi["listInstalledFonts"];
  onAppAppearancePreference: MarionDesktopApi["onAppAppearancePreference"];
  onAppInterfaceSizePreference: MarionDesktopApi["onAppInterfaceSizePreference"];
  onAppLanguagePreference: MarionDesktopApi["onAppLanguagePreference"];
  onAppLogoColorPreference: MarionDesktopApi["onAppLogoColorPreference"];
  openExternal: MarionDesktopApi["openExternal"];
  getSentMessageStats: MarionDesktopApi["getSentMessageStats"];
  reportRendererTiming: MarionDesktopApi["reportRendererTiming"];
  openUrl: MarionDesktopApi["openUrl"];
  openChatWindow: MarionDesktopApi["openChatWindow"];
  getChatWindows: MarionDesktopApi["getChatWindows"];
  onChatWindows: MarionDesktopApi["onChatWindows"];
  onQuitShortcutHint: MarionDesktopApi["onQuitShortcutHint"];
  onEditCommand: MarionDesktopApi["onEditCommand"];
  setAppAppearancePreference: MarionDesktopApi["setAppAppearancePreference"];
  setAppInterfaceSizePreference: MarionDesktopApi["setAppInterfaceSizePreference"];
  setAppLanguagePreference: MarionDesktopApi["setAppLanguagePreference"];
  setAppLogoColorPreference: MarionDesktopApi["setAppLogoColorPreference"];
  agent: Pick<
    MarionDesktopApi["agent"],
    | "readConversationPage"
    | "searchConversationMessages"
    | "searchConversationFiles"
    | "listRoutines"
    | "listAgents"
    | "onScopedEvent"
  >;
  acpRegistry: MarionDesktopApi["acpRegistry"];
  learning: Pick<MarionDesktopApi["learning"], "overview" | "onChanged">;
  routineFeed: MarionDesktopApi["routineFeed"];
  events: MarionDesktopApi["events"];
  plugins: Pick<MarionDesktopApi["plugins"], "onOpenListing" | "takePendingListing">;
  macAutomation: Pick<
    MarionDesktopApi["macAutomation"],
    "requestItem" | "accessState" | "health" | "askHealth" | "signingStatus" | "setUpSigning" | "onSigningProgress"
  >;
}

export function appPort(): AppPort {
  return window.marion;
}
