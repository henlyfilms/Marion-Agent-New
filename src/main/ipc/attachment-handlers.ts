import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { IMAGE_ATTACHMENT_EXTENSIONS, isOpenableAttachmentName } from "@marion/contracts/attachment-files";
import { ATTACHMENT_LIMITS } from "@marion/contracts/input-limits";
import type {
  AttachmentDataInput,
  ChooseAttachmentsInput,
  DownloadAttachmentsInput,
  FileAction,
  OpenAttachmentInput,
  OpenStoredFileInput,
} from "@marion/contracts/ipc";
import type { AppTranslate } from "@marion/i18n";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Schema } from "effect";
import { app, type BrowserWindow, dialog, type OpenDialogOptions, shell } from "electron";
import { type Zippable, zip } from "fflate";
import type { AgentService } from "../../backend/agent-service";
import { causeHelpers, runCauseEffect } from "../../backend/effect-boundary";
import type { MailboxStore } from "../../backend/mailbox-store";
import { openWithXdg } from "../external-link-opener";
import { localFilePreview } from "../file-preview";
import { filePreviewPages } from "../file-preview-pages";
import { pageWork } from "../page-work";
import {
  agentRequest,
  parseAttachmentData,
  parseAttachmentId,
  parseChooseAttachments,
  parseDownloadAttachments,
  parseFilePreviewPageUrl,
  parseImportAttachments,
  parseOpenAttachment,
  parseOpenSharedFile,
  parseOpenWorkspaceFile,
  parsePreviewPageHtml,
  parsePreviewSharedFile,
  parsePreviewWorkspaceFile,
} from "./agent-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { routeToServer } from "./route-to-server";
import { scopedHandler } from "./scoped-handler";

const logger = createMarionLogger("attachments");

export interface AttachmentIpcDependencies {
  service: Pick<
    AgentService,
    | "prepareAttachments"
    | "prepareImportedAttachments"
    | "discardDraftAttachment"
    | "resolveSharedFile"
    | "resolveLocalWorkspaceFile"
    | "listLocalWorkspaceDirectory"
  >;
  mailbox: Pick<MailboxStore, "resolveAttachment">;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function attachmentIpcHandlers({
  service,
  mailbox,
  getMainWindow,
  translate,
}: AttachmentIpcDependencies): Pick<IpcGroupHandlers, "agentAttachments" | "attachmentImports"> {
  const desktop = { getMainWindow, translate };
  return {
    attachmentImports: {
      importAttachments: scopedHandler(parseImportAttachments, (parsed) =>
        pageWork(() => runCauseEffect(service.prepareImportedAttachments(parsed.paths, parsed.data))),
      ),
    },
    agentAttachments: {
      importAttachmentData: scopedHandler(parseAttachmentData, (data) =>
        pageWork(() => runCauseEffect(service.prepareImportedAttachments([], data))),
      ),
      releaseFilePreview: payloadHandler(parseFilePreviewPageUrl, (pageUrl) => filePreviewPages.release(pageUrl)),
      addPreviewPage: payloadHandler(
        parsePreviewPageHtml,
        (html) =>
          filePreviewPages.add("text/html", new TextEncoder().encode(html), filePreviewPages.generation) ?? null,
      ),
      chooseAttachments: payloadHandler(agentRequest(parseChooseAttachments), (parsed) =>
        pageWork(async () => {
          const { serverId, payload } = parsed;
          const paths = await askForAttachments(desktop, payload.filter);
          if (paths.length === 0) return [];
          return routeToServer(serverId, () => runCauseEffect(service.prepareAttachments(paths)));
        }),
      ),
      discardDraftAttachment: scopedHandler(parseAttachmentId, (attachmentId) =>
        runCauseEffect(service.discardDraftAttachment(attachmentId)),
      ),
      downloadAttachments: payloadHandler(agentRequest(parseDownloadAttachments), async (scoped) => {
        await saveAttachments(desktop, scoped.payload, async ({ id }) => {
          const attachment = await runCauseEffect(mailbox.resolveAttachment(id));
          if (!attachment) throw new Error(sourceText("error.attachment.notFound"));
          if ((await stat(attachment.path)).size > ATTACHMENT_LIMITS.fileBytes)
            throw new Error(sourceText("error.attachment.fileTooLarge"));
          return readFile(attachment.path);
        });
      }),
      openAttachment: payloadHandler(agentRequest(parseOpenAttachment), (scoped) =>
        openAttachmentForServer({ mailbox, getMainWindow, translate }, scoped.serverId, scoped.payload),
      ),
      openSharedFile: scopedHandler(parseOpenSharedFile, async (parsed) => {
        const sharedFile = await runCauseEffect(
          service.resolveSharedFile(parsed.path, { allowDirectory: parsed.action === "reveal", followLinks: true }),
        );
        await deliverLocalFile(desktop, sharedFile.path, sharedFile.name, parsed.action, () =>
          openOrRevealPath(sharedFile.path),
        );
      }),
      openWorkspaceFile: scopedHandler(parseOpenWorkspaceFile, async (parsed) => {
        const workspaceFile = await runCauseEffect(service.resolveLocalWorkspaceFile(parsed.agentId, parsed.path));
        await deliverLocalFile(desktop, workspaceFile.path, workspaceFile.name, parsed.action, async () => {
          if (workspaceFile.insideWorkspace) await openOrRevealPath(workspaceFile.path);
          else shell.showItemInFolder(workspaceFile.path);
        });
      }),
      listWorkspaceDirectory: scopedHandler(parseOpenWorkspaceFile, (parsed) =>
        runCauseEffect(service.listLocalWorkspaceDirectory(parsed.agentId, parsed.path)),
      ),
      previewSharedFile: scopedHandler(parsePreviewSharedFile, async (parsed) => {
        const generation = filePreviewPages.generation;
        const sharedFile = await runCauseEffect(service.resolveSharedFile(parsed.path, { followLinks: true }));
        return runCauseEffect(
          localFilePreview(sharedFile.path, sharedFile.name, sharedFile.size, generation, parsed.maxBytes),
        );
      }),
      previewWorkspaceFile: scopedHandler(parsePreviewWorkspaceFile, async (parsed) => {
        const generation = filePreviewPages.generation;
        const workspaceFile = await runCauseEffect(
          service.resolveLocalWorkspaceFile(parsed.agentId, parsed.path, { exactPath: parsed.exactPath === true }),
        );
        return runCauseEffect(
          localFilePreview(workspaceFile.path, workspaceFile.name, workspaceFile.size, generation, parsed.maxBytes),
        );
      }),
    },
  };
}

type DesktopDialogs = Pick<AttachmentIpcDependencies, "getMainWindow" | "translate">;

export async function deliverLocalFile(
  { getMainWindow, translate }: DesktopDialogs,
  path: string,
  name: string,
  action: FileAction | undefined,
  open: () => Promise<void>,
): Promise<void> {
  if (action === "reveal") {
    shell.showItemInFolder(path);
    return;
  }
  if (action === "download") {
    const filePath = await chooseSavePath(getMainWindow(), translate, basename(name) || basename(path));
    if (filePath) await copyFile(path, filePath);
    return;
  }
  await open();
}

async function askForAttachments(
  { getMainWindow, translate }: DesktopDialogs,
  filter: ChooseAttachmentsInput["filter"],
): Promise<string[]> {
  const mainWindow = getMainWindow();
  const options: OpenDialogOptions = { properties: ["openFile", "multiSelections"] };
  if (filter === "images")
    options.filters = [{ name: translate("dialog.filter.images"), extensions: [...IMAGE_ATTACHMENT_EXTENSIONS] }];
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

export async function chooseAttachmentPaths(
  desktop: DesktopDialogs,
  filter: ChooseAttachmentsInput["filter"],
): Promise<AttachmentDataInput[]> {
  const files: AttachmentDataInput[] = [];
  let total = 0;
  for (const path of await askForAttachments(desktop, filter)) {
    const { size } = await stat(path);
    total += size;
    if (size > ATTACHMENT_LIMITS.fileBytes) throw new Error(sourceText("error.attachment.fileTooLarge"));
    if (total > ATTACHMENT_LIMITS.totalBytes) throw new Error(sourceText("error.attachment.totalTooLarge"));
    files.push({ name: basename(path), mimeType: "", bytes: new Uint8Array(await readFile(path)) });
  }
  return files;
}

export function saveAttachments(
  { getMainWindow, translate }: DesktopDialogs,
  input: DownloadAttachmentsInput,
  read: (item: DownloadAttachmentsInput["attachments"][number]) => Promise<Uint8Array>,
): Promise<void> {
  return runCauseEffect(
    saveAttachmentArchive(
      input,
      () => archiveIO(() => chooseSavePath(getMainWindow(), translate, "attachments.zip")),
      (item) => archiveIO(() => read(item)),
    ),
  );
}

export type OpenAttachmentDependencies = Pick<AttachmentIpcDependencies, "getMainWindow" | "translate"> & {
  mailbox: Pick<MailboxStore, "resolveAttachment">;
};

export function openAttachmentForServer(
  { mailbox, getMainWindow, translate }: OpenAttachmentDependencies,
  serverId: string,
  input: Omit<OpenAttachmentInput, "action"> & { action: OpenStoredFileInput["action"] },
): Promise<void> {
  return routeToServer<void>(serverId, async () => {
    const attachment = await runCauseEffect(mailbox.resolveAttachment(input.attachmentId));
    if (!attachment) throw new Error(sourceText("error.attachment.unavailable"));
    if (input.action === "save") {
      await saveInDownloads(attachment.name, attachment.path);
      return;
    }
    if (input.action === "download") {
      const safeId = basename(input.attachmentId).replace(/[^a-z0-9_-]/gi, "-") || "attachment";
      const suggestedName = basename(attachment.name) || `attachment-${safeId}`;
      const filePath = await chooseSavePath(getMainWindow(), translate, suggestedName);
      if (!filePath) return;
      await copyFile(attachment.path, filePath);
      return;
    }
    if (input.action === "reveal") {
      shell.showItemInFolder(attachment.path);
      return;
    }
    await openOrRevealPath(attachment.path);
  });
}

async function openPath(path: string): Promise<void> {
  if (process.platform === "linux") {
    await openWithXdg(path).catch((cause: unknown) => {
      logger.warn("No app on this computer opened the file.", toLogValue(cause));
      throw new Error(sourceText("error.attachment.noApp"));
    });
    return;
  }
  const error = await shell.openPath(path);
  if (error) throw new Error(error);
}

export async function openOrRevealPath(path: string): Promise<void> {
  if (isOpenableAttachmentName(path)) await openPath(path);
  else shell.showItemInFolder(path);
}

function safeFileName(name: string): string {
  return (
    name
      .replaceAll("\\", "/")
      .split("/")
      .at(-1)
      ?.replace(/[<>:"|?*\p{Cc}]/gu, "-")
      .replace(/[. ]+$/g, "") ?? ""
  );
}

const SAVE_NAME_ATTEMPTS = 1000;

async function saveInDownloads(name: string, source: string): Promise<void> {
  const safeName = safeFileName(name) || "attachment";
  const extension = extname(safeName);
  const stem = safeName.slice(0, safeName.length - extension.length);
  const folder = app.getPath("downloads");
  for (let attempt = 1; ; attempt++) {
    const path = join(folder, attempt === 1 ? safeName : `${stem} (${attempt})${extension}`);
    try {
      await copyFile(source, path, constants.COPYFILE_EXCL);
      return;
    } catch (error) {
      const exists = error instanceof Error && "code" in error && error.code === "EEXIST";
      if (!exists || attempt >= SAVE_NAME_ATTEMPTS) throw error;
    }
  }
}

async function chooseSavePath(
  mainWindow: BrowserWindow | null,
  translate: AppTranslate,
  suggestedName: string,
): Promise<string | undefined> {
  const extension = extname(suggestedName).slice(1).toLowerCase();
  const options: Electron.SaveDialogOptions = {
    defaultPath: join(app.getPath("downloads"), suggestedName),
    filters: [{ name: translate("dialog.filter.attachment"), extensions: extension ? [extension] : ["*"] }],
    showsTagField: false,
  };
  const result =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
  return result.canceled ? undefined : result.filePath || undefined;
}

class AttachmentArchiveFailed extends Schema.TaggedError<AttachmentArchiveFailed>()("AttachmentArchiveFailed", {
  cause: Schema.Defect(),
}) {}

const { io: archiveIO } = causeHelpers(AttachmentArchiveFailed);

function archiveFailure(message: string): Effect.Effect<never, AttachmentArchiveFailed> {
  return Effect.fail(new AttachmentArchiveFailed({ cause: new Error(message) }));
}

const saveAttachmentArchive = Effect.fn("Attachments.saveArchive")(function* (
  input: DownloadAttachmentsInput,
  chooseDestination: () => Effect.Effect<string | undefined, AttachmentArchiveFailed>,
  readAttachment: (
    item: DownloadAttachmentsInput["attachments"][number],
  ) => Effect.Effect<Uint8Array, AttachmentArchiveFailed>,
) {
  const destination = yield* chooseDestination();
  if (!destination) return;
  const files: Zippable = {};
  const usedNames = new Set<string>();
  let totalBytes = 0;
  for (const item of input.attachments) {
    const bytes = yield* readAttachment(item);
    totalBytes += bytes.byteLength;
    if (bytes.byteLength > ATTACHMENT_LIMITS.fileBytes)
      return yield* archiveFailure(sourceText("error.attachment.fileTooLarge"));
    if (totalBytes > ATTACHMENT_LIMITS.totalBytes)
      return yield* archiveFailure(sourceText("error.attachment.totalTooLarge"));
    const safeName = safeFileName(item.name) || "attachment";
    const extension = extname(safeName);
    const stem = safeName.slice(0, safeName.length - extension.length);
    let name = safeName;
    let suffix = 2;
    while (usedNames.has(name.toLowerCase()) || name === "__proto__") {
      name = `${stem} (${suffix++})${extension}`;
    }
    usedNames.add(name.toLowerCase());
    files[`./${name}`] = bytes;
  }
  const archive = yield* Effect.callback<Uint8Array, AttachmentArchiveFailed>((resume) => {
    zip(files, { level: 6 }, (error, data) =>
      resume(error ? Effect.fail(new AttachmentArchiveFailed({ cause: error })) : Effect.succeed(data)),
    );
  });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  yield* archiveIO(() => writeFile(temporary, archive, { mode: 0o600, flag: "wx" })).pipe(
    Effect.andThen(archiveIO(() => rename(temporary, destination))),
    Effect.ensuring(Effect.promise(() => rm(temporary, { force: true }))),
  );
});
