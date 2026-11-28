import { ATTACHMENT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentAccessLevels,
  type OpenBotDesktopApi,
  type StorageUsage,
  type StoredFileRow,
  WORKFLOW_ASSET_TYPES,
  WORKFLOW_PICTURE_TYPES,
  type WorkflowFileMediaKind,
  type WorkflowFolderAction,
  type WorkflowFoldersSnapshot,
  workflowAssetClipMedia,
  workflowAssetType,
} from "@openbot/contracts/ipc";
import type { WorkflowSpotEvent, WorkflowSpotInput } from "@openbot/contracts/team-protocol/workflow-presence-v1";
import type { WorkflowChannel, WorkflowPlace } from "@openbot/ui/features/workflows/workflow-model";
import { currentText } from "@openbot/ui/text";
import { type GitHubConnectorPort, githubConnectorPort } from "../connectors/github-connector-port";

type WorkflowsApi = OpenBotDesktopApi["workflows"];
type NoInputMethod = "list" | "githubCatalog" | "mediaProviders" | "mediaCredits" | "mediaCatalog" | "folders";
type BoundWorkflowsApi = {
  [Name in Exclude<keyof WorkflowsApi, NoInputMethod>]: (
    input: Parameters<WorkflowsApi[Name]>[0],
  ) => ReturnType<WorkflowsApi[Name]>;
} & { [Name in NoInputMethod]: () => ReturnType<WorkflowsApi[Name]> };

export interface WorkflowHost {
  workflows: BoundWorkflowsApi;
  onChanged(changed: (workflowId: string | null, agentId?: string) => void): () => void;
  places(): Promise<WorkflowPlace[]>;
  channels(): Promise<WorkflowChannel[]>;
  agentLevels(): Promise<AgentAccessLevels | null>;
  githubSupported(): boolean;
  mediaSupported(): boolean;
  clipsSupported(): boolean;
  mediaAccountSupported(): boolean;
  mediaTransparentSupported(): boolean;
  mediaSizeSupported(): boolean;
  agentFilesSupported(): boolean;
  answersSupported(): boolean;
  stepSettingsSupported(): boolean;
  pauseSupported(): boolean;
  portableSupported(): boolean;
  foldersSupported(): boolean;
  folders(): Promise<WorkflowFoldersSnapshot>;
  folderAction(action: WorkflowFolderAction): Promise<WorkflowFoldersSnapshot>;
  onFoldersChanged(changed: () => void): () => void;
  presenceSupported(): boolean;
  setSpot(input: WorkflowSpotInput): void;
  onSpot(changed: (event: WorkflowSpotEvent) => void): () => void;
  pictures(): Promise<readonly StoredFileRow[]>;
  uploadPicture(file: File): Promise<StoredFileRow>;
  downloadMedia?(attachmentId: string): Promise<void>;
  mediaUrl(attachmentId: string, kind: WorkflowFileMediaKind): string | null | undefined;
  mediaPreviewUrl(attachmentId: string): string | null | undefined;
  githubConnector: GitHubConnectorPort;
  hostName(): string | undefined;
  remote(): boolean;
  openUrl(url: string): Promise<void>;
}

function libraryPictures(usage: StorageUsage | null, clips: boolean): readonly StoredFileRow[] {
  const types = clips ? WORKFLOW_ASSET_TYPES : WORKFLOW_PICTURE_TYPES;
  return (usage?.files ?? [])
    .filter((file) => file.status === "available" && types.has(file.mimeType))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function checkPicture(file: File, maxBytes: number, clips: boolean): string {
  const { t } = currentText();
  const mimeType = workflowAssetType(file, clips);
  if (!mimeType) throw new Error(t(clips ? "error.workflow.assetType" : "error.workflow.pictureType"));
  if (file.size > maxBytes) throw new Error(t("error.attachment.fileTooLarge"));
  return mimeType;
}

export function keptPicture(fileId: string, file: File, mimeType: string, previewUrl: string | null): StoredFileRow {
  const clip = workflowAssetClipMedia(mimeType);
  return {
    id: fileId,
    name: file.name,
    size: file.size,
    kind: clip ? "file" : "image",
    mimeType,
    previewKind: clip ? "none" : "image",
    previewUrl,
    source: "generated",
    agentId: null,
    conversation: null,
    messageId: null,
    createdAt: new Date().toISOString(),
    status: "available",
    deletable: true,
  };
}

export function desktopMediaCredits(serverId: string) {
  return window.openbot.workflows.mediaCredits(serverId);
}

export function desktopWorkflowList(serverId: string) {
  return window.openbot.workflows.list(serverId);
}

export function onDesktopWorkflowsChanged(
  changed: (serverId: string, workflowId: string, agentId: string | undefined) => void,
): () => void {
  return window.openbot.agent.onScopedEvent((scoped) => {
    if (scoped.event.type === "workflows-changed")
      changed(scoped.serverId, scoped.event.workflowId, scoped.event.agentId);
  });
}

export function desktopWorkflowHost(serverId: string): WorkflowHost {
  const api = () => window.openbot.workflows;
  const mediaUrl = (attachmentId: string) => `openbot-attachment://file/${encodeURIComponent(attachmentId)}`;
  const mediaPreviewUrl = (attachmentId: string) => `${mediaUrl(attachmentId)}?preview=1`;
  return {
    workflows: {
      list: () => api().list(serverId),
      get: (workflowId) => api().get(workflowId, serverId),
      create: (input) => api().create(input, serverId),
      rename: (input) => api().rename(input, serverId),
      setPaused: (input) => api().setPaused(input, serverId),
      exportFile: (workflowId) => api().exportFile(workflowId, serverId),
      delete: (workflowId) => api().delete(workflowId, serverId),
      saveGraph: (input) => api().saveGraph(input, serverId),
      versions: (workflowId) => api().versions(workflowId, serverId),
      versionGraph: (input) => api().versionGraph(input, serverId),
      restoreVersion: (input) => api().restoreVersion(input, serverId),
      startRun: (input) => api().startRun(input, serverId),
      runStep: (input) => api().runStep(input, serverId),
      stopStep: (stepId) => api().stopStep(stepId, serverId),
      stopRun: (runId) => api().stopRun(runId, serverId),
      retryStep: (input) => api().retryStep(input, serverId),
      decide: (input) => api().decide(input, serverId),
      runs: (input) => api().runs(input, serverId),
      run: (runId) => api().run(runId, serverId),
      stepSettings: (stepId) => api().stepSettings(stepId, serverId),
      rotateWebhookSecret: (input) => api().rotateWebhookSecret(input, serverId),
      githubCatalog: () => api().githubCatalog(serverId),
      githubOptions: (input) => api().githubOptions(input, serverId),
      githubHistory: (workflowId) => api().githubHistory(workflowId, serverId),
      githubRunLastEvent: (input) => api().githubRunLastEvent(input, serverId),
      keepPicture: (draftId) => api().keepPicture(draftId, serverId),
      mediaProviders: () => api().mediaProviders(serverId),
      mediaCredits: () => api().mediaCredits(serverId),
      mediaCatalog: () => api().mediaCatalog(serverId),
      mediaPrice: (input) => api().mediaPrice(input, serverId),
      folders: () => api().folders(serverId),
      folderAction: (action) => api().folderAction(action, serverId),
    },
    onChanged(changed) {
      const unsubscribe = window.openbot.agent.onScopedEvent((scoped) => {
        if (scoped.serverId !== serverId) return;
        if (scoped.event.type === "workflows-changed") changed(scoped.event.workflowId, scoped.event.agentId);
        else if (scoped.event.type === "agent-access-changed") changed(null);
      });
      return () => {
        unsubscribe();
      };
    },
    foldersSupported: () => true,
    folders: () => api().folders(serverId),
    folderAction: (action) => api().folderAction(action, serverId),
    onFoldersChanged: (changed) =>
      window.openbot.agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId && scoped.event.type === "workflow-folders-changed") changed();
      }),
    presenceSupported: () => false,
    setSpot: () => undefined,
    onSpot: () => () => undefined,
    async places() {
      return [];
    },
    async channels() {
      const channels = await window.openbot.agent.listChannels(serverId);
      return channels.filter((channel) => !channel.archived).map((channel) => ({ id: channel.id, name: channel.name }));
    },
    async agentLevels() {
      return null;
    },
    async pictures() {
      return libraryPictures(await window.openbot.storage.getUsage({ scope: "host" }, serverId), true);
    },
    async uploadPicture(file) {
      const mimeType = checkPicture(file, ATTACHMENT_LIMITS.fileBytes, true);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const [draft] = await window.openbot.agent.importAttachmentData([{ name: file.name, mimeType, bytes }], serverId);
      if (!draft) throw new Error(currentText().t("error.workflow.pictureMissing"));
      const fileId = await api()
        .keepPicture(draft.id, serverId)
        .catch(async (error: unknown) => {
          await window.openbot.agent.discardDraftAttachment(draft.id, serverId).catch(() => undefined);
          throw error;
        });
      return keptPicture(fileId, file, mimeType, mediaUrl(fileId));
    },
    downloadMedia: (attachmentId) =>
      window.openbot.agent.openAttachment({ attachmentId, action: "download" }, serverId),
    githubSupported: () => true,
    mediaSupported: () => true,
    clipsSupported: () => true,
    mediaAccountSupported: () => true,
    mediaTransparentSupported: () => true,
    mediaSizeSupported: () => true,
    agentFilesSupported: () => true,
    answersSupported: () => true,
    stepSettingsSupported: () => true,
    pauseSupported: () => true,
    portableSupported: () => true,
    mediaUrl,
    mediaPreviewUrl,
    get githubConnector() {
      return githubConnectorPort();
    },
    hostName: () => undefined,
    remote: () => false,
    openUrl: (url) => window.openbot.openUrl(url),
  };
}
