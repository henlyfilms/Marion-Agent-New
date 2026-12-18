import type {
  AvatarImageInput,
  OwnerProfile,
  ReleaseBuildStatus,
  ServerSummary,
  UpdateStatus,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Button, Toaster, toast } from "@marion/ui";
import { DEFAULT_GENERAL_SETTINGS, type GeneralSettingsValue } from "@marion/ui/features/settings/app-settings";
import { createSignal, onCleanup } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { SettingsModal } from "../src/features/settings/SettingsModal";
import type { SettingsTab } from "../src/features/settings/settings-tabs";
import type { CodexLiveAccess } from "../src/features/speech/codex-live-access";
import { LayoutProvider } from "../src/layout";
import { PlatformProvider } from "../src/platform";
import { STORY_AGENTS, STORY_SERVERS } from "../src/preview/fixtures";
import type { MockVoiceOptions } from "../src/preview/mock-voice";
import { createMockMarion } from "./mock-marion";
import { SettingsPageStory } from "./settings-page-story";
import { previewStorySoundSettings } from "./sound-feedback-fixture";

const storyGeneralSettings: GeneralSettingsValue = {
  ...DEFAULT_GENERAL_SETTINGS,
  launchAtLogin: true,
  keepRunningInBackground: false,
  keepAwake: false,
  keepAwakeOnBattery: false,
  wakeForRoutines: false,
  quitGuard: "working",
};

const storyAppInfo = { name: "Marion Agent", version: "0.2.1", platform: "darwin", variant: "dev" } as const;
const storyAccount: OwnerProfile = {
  id: "owner",
  name: "Norbert",
  avatarUrl: null,
  chatColor: null,
};
const storyUpdateStatus: UpdateStatus = {
  phase: "idle",
  currentVersion: "0.2.1",
  availableVersion: null,
  progress: null,
  checkedAt: null,
  message: null,
  errorCode: null,
};

function storyInitialUpdateStatus(props: {
  scheduledRestart?: UpdateStatus["scheduledRestart"];
  stagedVersion?: string;
  notInstalled?: boolean;
  releaseBuild?: ReleaseBuildStatus;
}): UpdateStatus {
  if (props.releaseBuild)
    return props.releaseBuild.status === "ready"
      ? { ...storyUpdateStatus, phase: "available", availableVersion: "0.3.0", releaseBuild: props.releaseBuild }
      : { ...storyUpdateStatus, releaseBuild: props.releaseBuild };
  if (props.notInstalled)
    return {
      ...storyUpdateStatus,
      phase: "ready",
      availableVersion: "0.3.0",
      progress: 100,
      message: sourceText("error.update.notInstalled"),
    };
  if (props.scheduledRestart)
    return {
      ...storyUpdateStatus,
      phase: "ready",
      availableVersion: "0.3.0",
      scheduledRestart: props.scheduledRestart,
    };
  if (props.stagedVersion)
    return {
      ...storyUpdateStatus,
      phase: "up-to-date",
      checkedAt: new Date().toISOString(),
      stagedVersion: props.stagedVersion,
    };
  return storyUpdateStatus;
}

const storyAgentDock = {
  server: { id: STORY_SERVERS[0].id, name: STORY_SERVERS[0].name },
  agents: STORY_AGENTS,
  hiddenAgentIds: new Set<string>(),
};

function SettingsModalStory(props: {
  initialOpen: boolean;
  initialTab?: SettingsTab;
  openTab?: SettingsTab;
  scheduledRestart?: UpdateStatus["scheduledRestart"];
  stagedVersion?: string;
  notInstalled?: boolean;
  releaseBuild?: ReleaseBuildStatus;
  voice?: MockVoiceOptions;
  codexLiveAccess?: CodexLiveAccess;
  agentDock?: boolean;
  fullAccess?: boolean;
}) {
  const previousApi = window.marion;
  const mock = createMockMarion({ ...props.voice, fullAccess: props.fullAccess === true });
  window.marion = mock.api;
  onCleanup(() => {
    mock.dispose();
    toast.dismiss();
    if (window.marion === mock.api) window.marion = previousApi;
  });
  const [open, setOpen] = createSignal(props.initialOpen);
  const [value, setValue] = createSignal({ ...storyGeneralSettings });
  const [updateStatus, setUpdateStatus] = createSignal<UpdateStatus>(storyInitialUpdateStatus(props));
  const [account, setAccount] = createSignal<OwnerProfile>({ ...storyAccount });
  const [servers, setServers] = createSignal<readonly ServerSummary[]>(STORY_SERVERS);
  const updateServer = (serverId: string, change: Partial<ServerSummary>): void => {
    setServers((list) => list.map((server) => (server.id === serverId ? { ...server, ...change } : server)));
  };
  async function updateAccountAvatar(image: AvatarImageInput | null): Promise<void> {
    const avatarUrl = image
      ? `data:${image.mimeType};base64,${btoa(Array.from(image.bytes, (byte) => String.fromCharCode(byte)).join(""))}`
      : null;
    setAccount((current) => ({ ...current, avatarUrl }));
  }

  async function updateAccountName(name: string): Promise<void> {
    setAccount((current) => ({ ...current, name }));
  }

  async function runUpdateAction(): Promise<void> {
    const checkedAt = new Date().toISOString();
    setUpdateStatus(
      props.stagedVersion
        ? { ...storyUpdateStatus, phase: "available", availableVersion: props.stagedVersion, checkedAt }
        : { ...storyUpdateStatus, phase: "up-to-date", checkedAt },
    );
  }

  return (
    <PlatformProvider>
      <LayoutProvider>
        <SettingsPageStory
          title="Settings"
          controls={
            <Button variant="outline" type="button" onClick={() => setOpen(true)}>
              Open settings
            </Button>
          }
          onEscape={() => setOpen(false)}
        >
          {(page) => (
            <SettingsModal
              page={page()}
              initialTab={props.initialTab}
              openTab={props.openTab}
              codexLiveAccess={props.codexLiveAccess}
              onConnectCodex={() => setOpen(false)}
              open={open()}
              value={value()}
              onValueChange={(next) => {
                previewStorySoundSettings(value(), next);
                setValue(next);
              }}
              appInfo={storyAppInfo}
              servers={servers()}
              onSetServerNotificationLevel={async (serverId, level) =>
                updateServer(serverId, { notificationLevel: level })
              }
              updateStatus={updateStatus()}
              onCancelScheduledRestart={async () => {
                const { scheduledRestart: _cancelled, ...rest } = updateStatus();
                setUpdateStatus(rest);
              }}
              account={account()}
              onUpdateAccountName={updateAccountName}
              onUpdateAccountAvatar={updateAccountAvatar}
              onSetChatColor={async (chatColor) => {
                setAccount((current) => ({ ...current, chatColor }));
              }}
              onUpdateAction={runUpdateAction}
              agentDock={props.agentDock ? storyAgentDock : undefined}
            />
          )}
        </SettingsPageStory>
      </LayoutProvider>
      <Toaster />
    </PlatformProvider>
  );
}

const meta = {
  title: "Settings/SettingsModal",
  component: SettingsModal,
  args: {
    open: false,
    value: storyGeneralSettings,
    onValueChange: fn(),
    appInfo: storyAppInfo,
    updateStatus: storyUpdateStatus,
    onUpdateAction: fn(async () => undefined),
    account: storyAccount,
    onUpdateAccountName: fn(async () => undefined),
    onUpdateAccountAvatar: fn(async () => undefined),
    onSetChatColor: fn(async () => undefined),
  },
  parameters: {
    layout: "fullscreen",
    a11y: { test: "error" },
    viewport: {
      options: {
        settingsDesktop: {
          name: "Settings — 1200 × 820",
          styles: { width: "1200px", height: "820px" },
        },
        settingsNarrow: {
          name: "Settings — 640 × 720",
          styles: { width: "640px", height: "720px" },
        },
        settingsPhone: {
          name: "Settings — 420 × 760",
          styles: { width: "420px", height: "760px" },
        },
      },
    },
  },
} satisfies Meta<typeof SettingsModal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {
  render: () => <SettingsModalStory initialOpen />,
};

export const FullAccessOn: Story = {
  render: () => <SettingsModalStory initialOpen fullAccess />,
};

export const Narrow: Story = {
  render: () => <SettingsModalStory initialOpen />,
  parameters: { viewport: { defaultViewport: "settingsNarrow" } },
};

export const Profile: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="profile" />,
};

export const Notifications: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="notifications" />,
};

export const Voice: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="voice" />,
};

export const Keyboard: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="keyboard" />,
};

export const VoiceWhisperHungarian: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="voice"
      voice={{
        voiceModelsReady: ["parakeet-tdt-0.6b-v3", "whisper-turbo"],
        voiceSettings: { modelId: "whisper-turbo", language: "hu" },
      }}
    />
  ),
};

export const VoiceCohereLanguages: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="voice"
      voice={{
        voiceModelsReady: ["parakeet-tdt-0.6b-v3", "cohere-transcribe-03-2026"],
        voiceSettings: { modelId: "cohere-transcribe-03-2026", language: "hu" },
      }}
    />
  ),
};

export const VoiceRetiredBarkInUse: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="voice"
      voice={{
        voiceModelsReady: ["parakeet-tdt-0.6b-v3", "bark-3.0-plus"],
        voiceSettings: { modelId: "bark-3.0-plus", language: "automatic" },
      }}
    />
  ),
};

export const VoiceModelsDownloaded: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="voice"
      voice={{ voiceModelsReady: ["parakeet-tdt-0.6b-v3", "parakeet-unified-en-0.6b"], speechModelReady: true }}
    />
  ),
};

export const VoiceCodexSignIn: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="voice" codexLiveAccess="signIn" />,
};

export const AgentDock: Story = {
  render: () => <SettingsModalStory initialOpen agentDock initialTab="agent-dock" />,
};

export const ScheduledRemoteUpdate: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="updates"
      scheduledRestart={{ requestedBy: "Ada Lovelace", mode: "when-idle", waitingFor: ["agent-turn"] }}
    />
  ),
};

export const StagedRollout: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="updates" stagedVersion="0.3.0" />,
};

export const UpdateNotInstalled: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="updates" notInstalled />,
};

const storyReleaseBuild: ReleaseBuildStatus = {
  status: "building",
  runId: "4242",
  url: "https://github.com/henlyfilms/Marion-Agent-New/actions/runs/4242",
  startedAt: "2026-12-01T14:50:00Z",
  commitTitle: "Fix usage rail centering (#91)",
  completedAt: null,
  etaAt: "2026-12-01T15:12:00Z",
};

export const ReleaseBuilding: Story = {
  render: () => <SettingsModalStory initialOpen initialTab="updates" releaseBuild={storyReleaseBuild} />,
};

export const ReleaseReadyToInstall: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="updates"
      releaseBuild={{ ...storyReleaseBuild, status: "ready", completedAt: "2026-12-01T15:11:00Z", etaAt: null }}
    />
  ),
};

export const ReleaseFailed: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="updates"
      releaseBuild={{ ...storyReleaseBuild, status: "failed", completedAt: "2026-12-01T15:05:00Z", etaAt: null }}
    />
  ),
};

export const ReleaseSuperseded: Story = {
  render: () => (
    <SettingsModalStory
      initialOpen
      initialTab="updates"
      releaseBuild={{ ...storyReleaseBuild, status: "superseded", completedAt: "2026-12-01T15:01:00Z", etaAt: null }}
    />
  ),
};

export const Interactive: Story = {
  render: () => <SettingsModalStory initialOpen={false} />,
};
