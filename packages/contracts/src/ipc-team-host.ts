import type { AvatarColor } from "./ipc-agent-identity";
import type { AvatarImageInput } from "./ipc-agents";
import type { ClientBrowserCommandEvent } from "./team-protocol/client-browser-v1";
import type { HostAppearanceEvent, ServerAppearance } from "./team-protocol/host-appearance-v1";
import type { HostRestartEvent, HostRestartState } from "./team-protocol/host-update-v1";
import type { LiveVoiceEvent } from "./team-protocol/live-voice-v1";
import type { MachineAlertEvent } from "./team-protocol/machine-resources-v1";
import type { RemoteChatContentEvent } from "./team-protocol/remote-chat-content-v1";

export type { ServerAppearance } from "./team-protocol/host-appearance-v1";

export const LOCAL_SERVER_ID = "local";

export type ServerConnectionState = "online" | "connecting" | "offline" | "error" | "incompatible";
export type TeamRole = "owner" | "admin" | "member";

export function canAdministerServer(role: TeamRole | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export type ServerNotificationLevel = "all" | "needs-me" | "nothing";
export const SERVER_NOTIFICATION_LEVELS: readonly ServerNotificationLevel[] = ["all", "needs-me", "nothing"];

export interface ServerSummary {
  notificationsMuted: boolean;
  notificationsMutedUntil: number | null;
  notificationLevel: ServerNotificationLevel;
  id: string;
  name: string;
  kind: "local" | "computer";
  state: ServerConnectionState;
  logoUrl: string | null;
  appearance?: ServerAppearance | null;
  active: boolean;
  hostRestart?: { state: Exclude<HostRestartState, "none">; version: string | null } | null;
}

export interface UpdateHostIdentityInput {
  serverName?: string;
  logo?: AvatarImageInput | null;
  appearance?: ServerAppearance | null;
}

export interface TeamMemberSummary {
  id: string;
  username: string;
  email: string | null;
  name: string | null;
  avatarUrl?: string | null;
  chatColor?: AvatarColor;
  role: TeamRole;
  createdAt: string;
  disabled: boolean;
}

export interface TeamPresenceMember extends TeamMemberSummary {
  online: boolean;
  typingAgentId: string | null;
}

export interface TeamPresenceSnapshot {
  serverId: string | null;
  members: TeamPresenceMember[];
  updatedAt: string;
}

export interface DirectMessage {
  id: string;
  threadId: string;
  senderMemberId: string;
  recipientMemberId: string;
  text: string;
  createdAt: string;
  sequence: number;
}

export interface DirectThreadSummary {
  threadId: string;
  otherMemberId: string;
  lastMessage: DirectMessage;
  unreadCount: number;
  updatedAt: string;
}

export interface DirectConversationSnapshot {
  threadId: string;
  otherMemberId: string;
  messages: DirectMessage[];
  revision: number;
  readState?: DirectConversationReadState | undefined;
}

export type DirectConversationPageAnchor =
  | { type: "latest" }
  | { type: "before"; cursor: string }
  | { type: "around"; messageId: string };

export interface DirectConversationPage {
  threadId: string;
  otherMemberId: string;
  messages: DirectMessage[];
  revision: number;
  pageInfo: {
    hasOlder: boolean;
    olderCursor: string | null;
    olderCount?: number;
    oldestAt?: string;
  };
  readState?: DirectConversationReadState | undefined;
}

export interface DirectConversationReadState {
  unreadCount: number;
  firstUnreadMessageId: string | null;
  throughSequence: number;
}

export type TeamRealtimeEvent =
  | {
      type: "team-identity";
      serverId: string;
      serverName: string;
      logoVersion: string | null;
    }
  | {
      type: "team-presence";
      snapshot: TeamPresenceSnapshot;
    }
  | {
      type: "team-direct-message";
      message: DirectMessage;
      memberIds: [string, string];
    }
  | {
      type: "team-direct-typing";
      senderMemberId: string;
      recipientMemberId: string;
      typing: boolean;
    }
  | HostRestartEvent
  | HostAppearanceEvent
  | RemoteChatContentEvent
  | LiveVoiceEvent
  | MachineAlertEvent
  | ClientBrowserCommandEvent;

export interface TeamInviteSummary {
  id: string;
  role: Exclude<TeamRole, "owner">;
  expiresAt: string;
  usedAt: string | null;
  email: string | null;
  permanent: boolean;
  useCount: number;
}

export interface TeamSessionSummary {
  id: string;
  memberId: string;
  username: string;
  createdAt: string;
  expiresAt: string;
}
