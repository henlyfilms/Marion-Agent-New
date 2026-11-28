import { extname } from "node:path";
import type { AttachmentDataInput, RecentScreenshot, RecentScreenshotList } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { ScreenshotImages } from "../screenshot-images";
import type { ScreenshotContent, ScreenshotSource } from "../screenshot-source";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";
import { parseAttachScreenshot, parseListRecentScreenshots } from "./screenshot-inputs";

const THUMBNAIL_CONCURRENCY = 4;

export interface ScreenshotIpcDependencies {
  source: ScreenshotSource;
  images: ScreenshotImages;
  service: Pick<AgentService, "prepareImportedAttachments">;
}

export function screenshotIpcHandlers({
  source,
  images,
  service,
}: ScreenshotIpcDependencies): Pick<IpcGroupHandlers, "screenshots"> {
  const listRecent = Effect.fn("Screenshots.listRecent")(function* (limit: number) {
    const listing = yield* source.listRecent(limit);
    const screenshots = yield* Effect.forEach(
      listing.files,
      (file) =>
        images.thumbnail(file).pipe(
          Effect.map(
            (thumbnailUrl): RecentScreenshot => ({
              name: file.name,
              modifiedAt: file.modifiedAt,
              size: file.size,
              thumbnailUrl,
            }),
          ),
        ),
      { concurrency: THUMBNAIL_CONCURRENCY },
    );
    const list: RecentScreenshotList = {
      available: listing.folder !== null,
      folderName: listing.folder ? folderLabel(listing.folder.path) : "",
      screenshots,
    };
    return list;
  });

  const attachmentData = Effect.fn("Screenshots.attachmentData")(function* (content: ScreenshotContent) {
    if (content.file.mimeType !== "image/heic") {
      const data: AttachmentDataInput = {
        name: content.file.name,
        mimeType: content.file.mimeType,
        bytes: content.bytes,
      };
      return data;
    }
    const jpeg = yield* images.jpegCopy(content.file);
    if (!jpeg) return { name: content.file.name, mimeType: content.file.mimeType, bytes: content.bytes };
    const stem = content.file.name.slice(0, content.file.name.length - extname(content.file.name).length);
    return { name: `${stem}.jpg`, mimeType: "image/jpeg", bytes: jpeg };
  });

  const attach = Effect.fn("Screenshots.attach")(function* (name: string) {
    const content = yield* source.read(name);
    const data = yield* attachmentData(content);
    return yield* service.prepareImportedAttachments([], [data]);
  });

  return {
    screenshots: {
      listRecent: payloadHandler(parseListRecentScreenshots, ({ limit }) => Effect.runPromise(listRecent(limit))),
      attach: scopedHandler(parseAttachScreenshot, ({ name }) => runCauseEffect(attach(name))),
    },
  };
}

function folderLabel(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.at(-1) ?? path;
}
