import { createMemo, createSignal } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import type { ServerSettingsSection } from "./ServerSettingsModal";
import { useServers } from "./servers-context";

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
      serverSettingsTargetId,
    };
  },
});

export const ServerSettingsProvider = ServerSettings.provider;
export const useServerSettings = ServerSettings.use;
