import type { ServerAppearance } from "@openbot/contracts/ipc";
import { createSignal, onSettled } from "solid-js";
import { fn } from "storybook/test";
import { ServerSettingsModal, type ServerSettingsModalProps } from "../src/features/servers/ServerSettingsModal";
import { STORY_SERVERS } from "../src/preview/fixtures";
import { createMockOpenBot } from "./mock-openbot";
import { SettingsPageStory } from "./settings-page-story";

function storyServer(kind: (typeof STORY_SERVERS)[number]["kind"]) {
  const server = STORY_SERVERS.find((item) => item.kind === kind);
  if (!server) throw new Error(`Story server fixtures need a ${kind} server.`);
  return server;
}

export const STORY_LOCAL_SERVER = storyServer("local");
export const STORY_REMOTE_SERVER = storyServer("remote");

export const serverSettingsArgs = () =>
  ({
    open: true,
    platform: "darwin",
    server: STORY_LOCAL_SERVER,
    loading: false,
    loadError: null,
    onRetry: fn(async () => undefined),
    onSaveIdentity: fn(async () => undefined),
    onSaveAppearance: fn(async () => undefined),
  }) satisfies Omit<ServerSettingsModalProps, "page">;

export function ServerSettingsStory(props: { settings: Omit<ServerSettingsModalProps, "page"> }) {
  const previous = window.openbot;
  const mock = createMockOpenBot();
  window.openbot = mock.api;
  onSettled(() => () => {
    mock.dispose();
    window.openbot = previous;
  });
  const [appearance, setAppearance] = createSignal<ServerAppearance | null | undefined>(undefined);
  const server = () => {
    const saved = appearance();
    return saved === undefined ? props.settings.server : { ...props.settings.server, appearance: saved };
  };
  const saveAppearance = async (next: ServerAppearance | null) => {
    await props.settings.onSaveAppearance?.(next);
    setAppearance(next);
  };
  return (
    <SettingsPageStory title="Server settings">
      {(page) => (
        <ServerSettingsModal {...props.settings} server={server()} onSaveAppearance={saveAppearance} page={page()} />
      )}
    </SettingsPageStory>
  );
}
