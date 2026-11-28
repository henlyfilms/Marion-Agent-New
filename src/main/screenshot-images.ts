import { SCREENSHOT_THUMBNAIL_PREFIXES } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { nativeImage } from "electron";
import type { ScreenshotFile } from "./screenshot-source";

const THUMBNAIL_SIZE = { width: 360, height: 240 } as const;
const THUMBNAIL_QUALITY = 72;
const CONVERTED_SIZE = { width: 4096, height: 4096 } as const;
const CONVERTED_QUALITY = 90;

export interface ScreenshotImages {
  readonly thumbnail: (file: ScreenshotFile) => Effect.Effect<string | null>;
  readonly jpegCopy: (file: ScreenshotFile) => Effect.Effect<Uint8Array | null>;
}

const quickLookImage = (path: string, size: { width: number; height: number }) =>
  Effect.tryPromise(() => nativeImage.createThumbnailFromPath(path, size)).pipe(
    Effect.map((image) => (image.isEmpty() ? null : image)),
    Effect.orElseSucceed(() => null),
  );

export const electronScreenshotImages: ScreenshotImages = {
  thumbnail: (file) =>
    quickLookImage(file.path, THUMBNAIL_SIZE).pipe(
      Effect.map((image) => {
        if (!image) return null;
        const url = `${SCREENSHOT_THUMBNAIL_PREFIXES[0]}${image.toJPEG(THUMBNAIL_QUALITY).toString("base64")}`;
        return url.length > SCREENSHOT_THUMBNAIL_PREFIXES[0].length ? url : null;
      }),
    ),
  jpegCopy: (file) =>
    quickLookImage(file.path, CONVERTED_SIZE).pipe(
      Effect.map((image) => {
        const bytes = image?.toJPEG(CONVERTED_QUALITY);
        return bytes && bytes.byteLength > 0 ? new Uint8Array(bytes) : null;
      }),
    ),
};
