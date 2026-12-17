import { ATTACHMENT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentAccessLevels,
  LOCAL_SERVER_ID,
  type MarionDesktopApi,
  type StorageUsage,
  type StoredFileRow,
  WORKFLOW_ASSET_TYPES,
  WORKFLOW_PICTURE_TYPES,
  type WorkflowFileMediaKind,
  type WorkflowFolderAction,
  type WorkflowFoldersSnapshot,
  workflowAssetClipMedia,
  workflowAssetType,
} from "@marion/contracts/ipc";
import type { WorkflowChannel, WorkflowPlace } from "@marion/ui/features/workflows/workflow-model";
import { currentText } from "@marion/ui/text";
import { type GitHubConnectorPort, githubConnectorPort } from "../connectors/github-connector-port";

type WorkflowsApi = MarionDesktopApi["workflows"];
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
  folders(): Promise<WorkflowFoldersSnapshot>;
  folderAction(action: WorkflowFolderAction): Promise<WorkflowFoldersSnapshot>;
  onFoldersChanged(changed: () => void): () => void;
  pictures(): Promise<readonly StoredFileRow[]>;
  uploadPicture(file: File): Promise<StoredFileRow>;
  downloadMedia?(attachmentId: string): Promise<void>;
  mediaUrl(attachmentId: string, kind: WorkflowFileMediaKind): string | null | undefined;
  mediaPreviewUrl(attachmentId: string): string | null | undefined;
  githubConnector: GitHubConnectorPort;
  hostName(): string | undefined;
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
  return window.marion.workflows.mediaCredits(serverId);
}

export function desktopWorkflowList(serverId: string) {
  return window.marion.workflows.list(serverId);
}

export function onDesktopWorkflowsChanged(
  changed: (serverId: string, workflowId: string, agentId: string | undefined) => void,
): () => void {
  return window.marion.agent.onScopedEvent((scoped) => {
    if (scoped.event.type === "workflows-changed")
      changed(scoped.serverId, scoped.event.workflowId, scoped.event.agentId);
  });
}

export function desktopWorkflowHost(serverId: string): WorkflowHost {
  const api = () => window.marion.workflows;
  const mediaUrl = (attachmentId: string) => `marion-attachment://file/${encodeURIComponent(attachmentId)}`;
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
      const unsubscribe = window.marion.agent.onScopedEvent((scoped) => {
        if (scoped.serverId !== serverId) return;
        if (scoped.event.type === "workflows-changed") changed(scoped.event.workflowId, scoped.event.agentId);
        else if (scoped.event.type === "agent-access-changed") changed(null);
      });
      return () => {
        unsubscribe();
      };
    },
    folders: () => api().folders(serverId),
    folderAction: (action) => api().folderAction(action, serverId),
    onFoldersChanged: (changed) =>
      window.marion.agent.onScopedEvent((scoped) => {
        if (scoped.serverId === serverId && scoped.event.type === "workflow-folders-changed") changed();
      }),
    async places() {
      if (serverId !== LOCAL_SERVER_ID) return [];
      const places = await window.marion.messagingGateways.places();
      return places.flatMap((place) =>
        place.platform === "telegram" || place.platform === "slack" || place.platform === "discord"
          ? [
              {
                connectionId: place.connectionId,
                placeId: place.placeId,
                label: currentText().t("status.messaging.gateway.source", {
                  platform: place.connection,
                  name: place.name,
                }),
                platform: place.platform,
                connection: place.connection,
                name: place.name,
              },
            ]
          : [],
      );
    },
    async channels() {
      const channels = await window.marion.agent.listChannels(serverId);
      return channels.filter((channel) => !channel.archived);
    },
    async agentLevels() {
      return null;
    },
    async pictures() {
      return libraryPictures(await window.marion.storage.getUsage({ scope: "host" }, serverId), true);
    },
    async uploadPicture(file) {
      const mimeType = checkPicture(file, ATTACHMENT_LIMITS.fileBytes, true);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const [draft] = await window.marion.agent.importAttachmentData([{ name: file.name, mimeType, bytes }], serverId);
      if (!draft) throw new Error(currentText().t("error.workflow.pictureMissing"));
      const fileId = await api()
        .keepPicture(draft.id, serverId)
        .catch(async (error: unknown) => {
          await window.marion.agent.discardDraftAttachment(draft.id, serverId).catch(() => undefined);
          throw error;
        });
      return keptPicture(fileId, file, mimeType, mediaUrl(fileId));
    },
    downloadMedia: (attachmentId) => window.marion.agent.openAttachment({ attachmentId, action: "download" }, serverId),
    mediaUrl,
    mediaPreviewUrl,
    get githubConnector() {
      return githubConnectorPort();
    },
    hostName: () => undefined,
    openUrl: (url) => window.marion.openUrl(url),
  };
}
