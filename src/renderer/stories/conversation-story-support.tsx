import { serializeAttachmentReference } from "@marion/contracts/attachment-references";
import type { AvatarImageInput, UpdateAgentInput } from "@marion/contracts/ipc";
import type { AgentMessage as RendererAgentMessage } from "@marion/ui/data";
import { onCleanup, type ParentProps } from "solid-js";
import { fn } from "storybook/test";
import { AnsweredPromptsProvider } from "../src/answered-prompts";
import { AuthProvider } from "../src/features/account/account-context";
import { AgentTasksProvider } from "../src/features/agent-tasks/agent-tasks-context";
import { AgentThreadsProvider } from "../src/features/agent-threads/agent-threads-context";
import { AgentActionsProvider } from "../src/features/agents/agent-actions";
import { AgentReadTrackingProvider } from "../src/features/agents/agent-read-tracking";
import { AgentsProvider } from "../src/features/agents/agents-context";
import { BrowserTabsProvider } from "../src/features/browser/browser-context";
import { ChannelsProvider } from "../src/features/channels/channels-context";
import { type Conversation, createConversationController } from "../src/features/conversation/Conversation";
import { ConversationView } from "../src/features/conversation/ConversationView";
import { ConversationProvider } from "../src/features/conversation/conversation-context";
import { ConversationControllerProvider } from "../src/features/conversation/conversation-controller-context";
import { CustomAgentsProvider } from "../src/features/custom-agents/custom-agents-context";
import { CustomProvidersProvider } from "../src/features/custom-providers/custom-providers-context";
import { ProviderDetectionProvider } from "../src/features/custom-providers/provider-detection-context";
import { DynamicIslandProvider } from "../src/features/dynamic-island/dynamic-island-context";
import { SetupProvider } from "../src/features/onboarding/onboarding-context";
import { ServerScopeProvider } from "../src/features/servers/server-scope";
import { ServerSelectionProvider } from "../src/features/servers/server-selection";
import { ServerSettingsProvider } from "../src/features/servers/server-settings";
import { ServerSwitchProvider } from "../src/features/servers/server-switch";
import { ServersProvider } from "../src/features/servers/servers-context";
import { SettingsProvider } from "../src/features/settings/settings-context";
import { SidebarProvider } from "../src/features/sidebar/sidebar-context";
import { PresenceProvider } from "../src/features/team/team-context";
import { UpdatesProvider } from "../src/features/updates/updates-context";
import { WhatsNewProvider } from "../src/features/updates/whats-new-context";
import { UsageProvider } from "../src/features/usage/usage-context";
import { WindowPageProvider } from "../src/features/window/window-page-context";
import { LayoutProvider } from "../src/layout";
import { NavigationProvider } from "../src/navigation";
import { PlatformProvider } from "../src/platform";
import { ProvidersProvider } from "../src/providers";
import { TurnsProvider } from "../src/turns";
import { UiErrorsProvider } from "../src/ui-errors";
import {
  requireFixture,
  STORY_AGENT_STATUS,
  STORY_AGENTS,
  STORY_ATTACHMENTS,
  STORY_CONVERSATION_MESSAGES,
  STORY_MODELS,
  STORY_SERVERS,
} from "./fixtures";
import { createMockMarion } from "./mock-marion";

export const CONVERSATION_STORY_ATTACHMENT = requireFixture(STORY_ATTACHMENTS[0], "Story attachment");

export const CONVERSATION_STORY_MESSAGES: RendererAgentMessage[] = STORY_CONVERSATION_MESSAGES.map((message) => ({
  id: message.id,
  author: message.author === "user" ? "you" : "agent",
  body:
    message.id === "message-agent-1"
      ? `${message.text}\n\nPlease review ${serializeAttachmentReference(CONVERSATION_STORY_ATTACHMENT.name, CONVERSATION_STORY_ATTACHMENT.id)} before editing the implementation notes.\n\nTransformers scale well with data and compute [1], though attention is quadratic in sequence length [2].`
      : message.text,
  time: "10:00",
  ...(message.itemType === undefined ? {} : { itemType: message.itemType }),
  ...(message.senderAgentId === undefined ? {} : { senderAgentId: message.senderAgentId }),
  ...(message.replyToMessageId === undefined ? {} : { replyToMessageId: message.replyToMessageId }),
  ...(message.attachments === undefined ? {} : { attachments: message.attachments }),
  ...(message.id === "message-agent-1"
    ? {
        citations: [
          {
            number: 1,
            label: "Attention Is All You Need",
            url: "https://arxiv.org/abs/1706.03762",
            host: "arxiv.org",
          },
          {
            number: 2,
            label: "Efficient Transformers: A Survey",
            url: "https://arxiv.org/abs/2009.06732",
            host: "arxiv.org",
          },
        ],
      }
    : {}),
  ...(message.exchange === undefined ? {} : { exchange: message.exchange }),
  ...(message.reaction === undefined ? {} : { reaction: message.reaction }),
  kind: message.exchange ? "exchange" : message.plan ? "plan" : "text",
  ...(message.plan ? { plan: { ...message.plan, stopped: false } } : {}),
}));

export function StoryAppProviders(props: ParentProps) {
  return (
    <PlatformProvider>
      <AuthProvider>
        <SetupProvider>
          <WhatsNewProvider>
            <SettingsProvider>
              <LayoutProvider>
                <UpdatesProvider>
                  <CustomProvidersProvider>
                    <CustomAgentsProvider>
                      <ProviderDetectionProvider>
                        <ServersProvider>
                          <DynamicIslandProvider>
                            <ServerSettingsProvider>
                              <ServerSwitchProvider>
                                <AnsweredPromptsProvider>
                                  <UiErrorsProvider>
                                    <UsageProvider>
                                      <WindowPageProvider>
                                        <AgentReadTrackingProvider>{props.children}</AgentReadTrackingProvider>
                                      </WindowPageProvider>
                                    </UsageProvider>
                                  </UiErrorsProvider>
                                </AnsweredPromptsProvider>
                              </ServerSwitchProvider>
                            </ServerSettingsProvider>
                          </DynamicIslandProvider>
                        </ServersProvider>
                      </ProviderDetectionProvider>
                    </CustomAgentsProvider>
                  </CustomProvidersProvider>
                </UpdatesProvider>
              </LayoutProvider>
            </SettingsProvider>
          </WhatsNewProvider>
        </SetupProvider>
      </AuthProvider>
    </PlatformProvider>
  );
}

export function StoryScopedProviders(props: ParentProps) {
  return (
    <PresenceProvider>
      <AgentsProvider>
        <ChannelsProvider>
          <ProvidersProvider>
            <TurnsProvider>
              <AgentTasksProvider>
                <AgentThreadsProvider>
                  <ConversationProvider>
                    <BrowserTabsProvider>
                      <SidebarProvider>
                        <NavigationProvider>
                          <ServerSelectionProvider>
                            <AgentActionsProvider>
                              <ServerScopeProvider>{props.children}</ServerScopeProvider>
                            </AgentActionsProvider>
                          </ServerSelectionProvider>
                        </NavigationProvider>
                      </SidebarProvider>
                    </BrowserTabsProvider>
                  </ConversationProvider>
                </AgentThreadsProvider>
              </AgentTasksProvider>
            </TurnsProvider>
          </ProvidersProvider>
        </ChannelsProvider>
      </AgentsProvider>
    </PresenceProvider>
  );
}

export const CONVERSATION_STORY_ARGS: Parameters<typeof Conversation>[0] = {
  agentStatus: STORY_AGENT_STATUS,
  agent: STORY_AGENTS[0],
  agents: STORY_AGENTS,
  modelOptions: STORY_MODELS,
  messages: CONVERSATION_STORY_MESSAGES,
  unreadCount: 0,
  firstUnreadMessageId: null,
  loaded: true,
  activeTurnId: null,
  globalOverlayOpen: false,
  settingsRequest: null,
  messageFocusRequest: null,
  queue: undefined,
  browserTabs: [],
  activeBrowserTabId: null,
  browserVisibilitySuspended: false,
  browserControlState: { sessions: [] },
  server: STORY_SERVERS[0],
  isOwnSender: (senderId) => senderId === "member-self",
  prompt: undefined,
  approval: undefined,
  browserTakeover: undefined,
  onSelectAgent: fn(),
  onUpdateAgent: async (_agentId: string, _updates: Omit<UpdateAgentInput, "agentId">) => undefined,
  onSetAgentAvatar: async (_agentId: string, _image: AvatarImageInput | null) => undefined,
  onSendMessage: async (_body: string, _attachmentDraftIds: string[], _replyToMessageId: string | null) => ({
    messageId: `storybook-sent-${Date.now()}`,
  }),
  onMarkRead: async () => undefined,
  onTypingChange: fn(),
  onAnswerPrompt: async (_answers: Record<string, string[]>) => true,
  onRespondToApproval: async (_decision: "accept" | "decline") => true,
  onRespondToBrowserTakeover: async (_decision: "complete" | "cancel") => true,
  onCancelQueuedMessage: fn(),
  onSteerQueuedMessage: fn(),
  onUpdateQueuedMessage: async (
    _deliveryId: string,
    _text: string,
    _keepAttachmentIds: string[],
    _attachmentDraftIds: string[],
  ) => true,
  onReorderQueue: fn(),
  onActivateBrowserTab: fn(),
  onCloseBrowserTab: fn(),
  onStop: fn(),
};

export function StoryWorkspaceProviders(props: ParentProps) {
  const controller = createConversationController({ onTypingChange: CONVERSATION_STORY_ARGS.onTypingChange });
  return (
    <StoryAppProviders>
      <ConversationControllerProvider controller={controller}>
        <StoryScopedProviders>{props.children}</StoryScopedProviders>
      </ConversationControllerProvider>
    </StoryAppProviders>
  );
}

export function StoryConversation(props: Partial<Parameters<typeof ConversationView>[0]>) {
  const previousApi = window.marion;
  const mock = createMockMarion();
  const controller = createConversationController({ onTypingChange: CONVERSATION_STORY_ARGS.onTypingChange });
  window.marion = mock.api;
  onCleanup(() => {
    mock.dispose();
    window.marion = previousApi;
  });
  return (
    <div class="conversation-story-frame">
      <StoryAppProviders>
        <ConversationControllerProvider controller={controller}>
          <StoryScopedProviders>
            <ConversationView {...CONVERSATION_STORY_ARGS} {...props} />
          </StoryScopedProviders>
        </ConversationControllerProvider>
      </StoryAppProviders>
    </div>
  );
}
