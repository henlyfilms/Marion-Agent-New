import type { AgentProviderId } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { createMemo, createSignal } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import type { ServerSettingsSection } from "./ServerSettingsModal";
import { useServers } from "./servers-context";

export interface ServerSettingFocus {
  section: ServerSettingsSection;
  anchor: AppTextKey | null;
  provider: AgentProviderId | null;
  nonce: number;
}

const ServerSettings = createSimpleContext({
  name: "Server settings",
  init: () => {
    const { servers } = useServers();
    const [serverSettingsTargetId, setServerSettingsTargetId] = createSignal<string | null>(null);
    const [serverSettingsSection, setServerSettingsSection] = createSignal<ServerSettingsSection | null>(null);
    const [serverSettingsShownSection, setServerSettingsShownSection] = createSignal<ServerSettingsSection | null>(
      null,
    );
    const [serverSettingsOpen, setServerSettingsOpen] = createSignal(false);
    const [serverSettingsOpenRequest, setServerSettingsOpenRequest] = createSignal(0);
    const [serverSettingFocus, setServerSettingFocus] = createSignal<ServerSettingFocus | null>(null);
    let serverSettingFocusNonce = 0;
    let serverSettingsRestoreTarget: HTMLElement | null = null;

    const serverSettingsTarget = createMemo(() => servers().find((server) => server.id === serverSettingsTargetId()));

    function openServerSettings(
      serverId: string,
      trigger: HTMLElement | null,
      section: ServerSettingsSection | null = null,
    ): void {
      setServerSettingsSection(section);
      serverSettingsRestoreTarget = trigger;
      setServerSettingsTargetId(serverId);
      setServerSettingsOpen(true);
      setServerSettingsOpenRequest((count) => count + 1);
    }

    function openServerSettingRow(
      serverId: string,
      trigger: HTMLElement | null,
      focus: Omit<ServerSettingFocus, "nonce">,
    ): void {
      setServerSettingFocus({ ...focus, nonce: ++serverSettingFocusNonce });
      openServerSettings(serverId, trigger, focus.section);
    }

    return {
      serverSettingsTarget,
      serverSettingsSection,
      serverSettingsShownSection,
      setServerSettingsShownSection,
      serverSettingsOpen,
      setServerSettingsOpen,
      serverSettingsOpenRequest,
      serverSettingsRestoreTarget: () => serverSettingsRestoreTarget,
      openServerSettings,
      openServerSettingRow,
      serverSettingFocus,
      serverSettingsTargetId,
    };
  },
});

export const ServerSettingsProvider = ServerSettings.provider;
export const useServerSettings = ServerSettings.use;
