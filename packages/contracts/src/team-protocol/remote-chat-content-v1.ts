const REMOTE_CHAT_CONTENT_EVENT = "remote-chat-content";

export interface RemoteChatContentEvent {
  type: typeof REMOTE_CHAT_CONTENT_EVENT;
  serverId: string;
  enabled: boolean;
}
