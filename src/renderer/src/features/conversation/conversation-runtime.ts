import type { AgentNotificationLevelsSnapshot, MarionDesktopApi } from "@marion/contracts/ipc";

export interface ConversationRuntime {
  agent: Pick<
    MarionDesktopApi["agent"],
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
    Partial<Pick<MarionDesktopApi["agent"], "openMessageLink" | "pasteMessageLink" | "cancelMessageLink">> &
    Partial<Pick<MarionDesktopApi["agent"], "retryAttachmentImport" | "discardAttachmentImport">> &
    Partial<Pick<MarionDesktopApi["agent"], "testMcpServer">>;
  browser: Pick<
    MarionDesktopApi["browser"],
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
    MarionDesktopApi["voice"],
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
  openUrl: MarionDesktopApi["openUrl"];
  taskTeach: MarionDesktopApi["taskTeach"];
}

export interface AgentNotificationLevelCalls {
  list(): Promise<AgentNotificationLevelsSnapshot>;
  subscribe?(listener: (levels: AgentNotificationLevelsSnapshot) => void): () => void;
}

export function conversationRuntime(): ConversationRuntime {
  return window.marion;
}
