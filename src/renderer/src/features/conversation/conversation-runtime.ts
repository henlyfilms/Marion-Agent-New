import type { AgentNotificationLevelsSnapshot, OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface ConversationRuntime {
  agent: Pick<
    OpenBotDesktopApi["agent"],
    | "discardDraftAttachment"
    | "importAttachmentData"
    | "downloadAttachments"
    | "editQueuedMessage"
    | "listInstalledSkills"
    | "listMcpServers"
    | "listWorkspaceDirectory"
    | "onAttachmentImport"
    | "openAttachment"
    | "openSharedFile"
    | "openWorkspaceFile"
    | "previewSharedFile"
    | "previewWorkspaceFile"
    | "respondToBrowserSecret"
    | "setMessageReaction"
  > &
    Partial<Pick<OpenBotDesktopApi["agent"], "openMessageLink" | "pasteMessageLink" | "cancelMessageLink">> &
    Partial<Pick<OpenBotDesktopApi["agent"], "retryAttachmentImport" | "discardAttachmentImport">> &
    Partial<Pick<OpenBotDesktopApi["agent"], "testMcpServer">>;
  browser: Pick<
    OpenBotDesktopApi["browser"],
    | "capturePreview"
    | "closePictureInPicture"
    | "closeWindow"
    | "focusWindow"
    | "navigate"
    | "onPictureInPictureEvent"
    | "onWindowEvent"
    | "open"
    | "openPictureInPicture"
    | "openWindow"
    | "publishWindowModel"
    | "reload"
    | "stop"
    | "answerPermission"
    | "answerHttpSignIn"
    | "releaseControl"
    | "setVisible"
    | "startTeach"
    | "stopTeach"
    | "takeControl"
  >;
  voice: Pick<
    OpenBotDesktopApi["voice"],
    | "getSettings"
    | "setSettings"
    | "getServer"
    | "onModelStatus"
    | "prepareModel"
    | "downloadModel"
    | "transcribe"
    | "startStream"
    | "appendStream"
    | "finishStream"
    | "cancelStream"
    | "onStreamTranscript"
  >;
  openUrl: OpenBotDesktopApi["openUrl"];
}

export interface AgentNotificationLevelCalls {
  list(): Promise<AgentNotificationLevelsSnapshot>;
  subscribe?(listener: (levels: AgentNotificationLevelsSnapshot) => void): () => void;
}

export function conversationRuntime(): ConversationRuntime {
  return window.openbot;
}
