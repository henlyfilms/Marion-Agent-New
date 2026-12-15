import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type RasterImageMimeType, sniffImageMimeType } from "@marion/contracts/attachment-files";
import { imageSizeFromBytes } from "@marion/contracts/image-size";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import { IMAGE_LIMITS, IMAGE_MAX_PIXELS, type ImageLimit, type ImageTarget } from "./image-limits";
import { type FittedImage, ImageFitError, type ImageFitter, READ_IMAGE_MAX_FILE_BYTES } from "./image-reader";

const logger = createMarionLogger("image-fit");

const SIPS_PATH = "/usr/bin/sips";
const SIPS_DEADLINE_MS = 30_000;
const SIPS_OUTPUT_BYTES = 64 * 1024;
const FIRST_JPEG_QUALITY = 85;
const LOWEST_JPEG_QUALITY = 60;
const FIT_ATTEMPTS = 5;

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type OutputFormat = "jpeg" | "png";

export interface ConvertRequest {
  readonly format: OutputFormat;
  readonly maxEdge: number | null;
  readonly orientation: number;
  readonly quality: number;
}

export interface ConvertedImage {
  readonly bytes: Buffer;
  readonly orientation: number;
}

export interface ImageCodec {
  readonly probe: (
    file: Buffer,
    mimeType: RasterImageMimeType,
  ) => Effect.Effect<{ width: number; height: number }, ImageFitError>;
  readonly convert: (
    file: Buffer,
    mimeType: RasterImageMimeType,
    request: ConvertRequest,
  ) => Effect.Effect<ConvertedImage, ImageFitError>;
}

interface ImageFacts {
  readonly mimeType: RasterImageMimeType;
  readonly width: number | null;
  readonly height: number | null;
  readonly orientation: number;
  readonly animated: boolean;
}

export function imageFacts(file: Buffer): ImageFacts | null {
  const mimeType = sniffImageMimeType(file);
  if (!mimeType) return null;
  if (mimeType === "image/jpeg") {
    const facts = jpegFacts(file);
    return { mimeType, width: facts.width, height: facts.height, orientation: facts.orientation, animated: false };
  }
  const size = imageSizeFromBytes(file);
  const known = { width: size?.width ?? null, height: size?.height ?? null };
  if (mimeType === "image/png") return { mimeType, ...known, orientation: pngOrientation(file), animated: false };
  if (mimeType === "image/gif") return { mimeType, ...known, orientation: 1, animated: isAnimatedGif(file) };
  if (mimeType === "image/webp") return { mimeType, ...known, ...webpFacts(file) };
  return { mimeType, width: null, height: null, orientation: 1, animated: false };
}

export function jpegFacts(file: Buffer): {
  orientation: number;
  pixels: number;
  width: number | null;
  height: number | null;
} {
  let orientation: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let offset = 2;
  while (offset + 4 <= file.length) {
    const marker = file[offset + 1] ?? 0;
    if (file[offset] !== 0xff || marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    if (marker === 0xda) break;
    const end = Math.min(file.length, offset + 2 + file.readUInt16BE(offset + 2));
    const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (frame && offset + 9 <= end && width === null) {
      height = file.readUInt16BE(offset + 5);
      width = file.readUInt16BE(offset + 7);
    }
    if (orientation === null && marker === 0xe1 && file.toString("latin1", offset + 4, offset + 10) === "Exif\0\0")
      orientation = tiffOrientation(file, offset + 10, end);
    offset = end;
  }
  return { orientation: orientation ?? 1, pixels: (width ?? 0) * (height ?? 0), width, height };
}

function tiffOrientation(file: Buffer, tiff: number, end: number): number {
  if (tiff + 8 > end) return 1;
  const order = file.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return 1;
  const little = order === "II";
  const u16 = (at: number) => (little ? file.readUInt16LE(at) : file.readUInt16BE(at));
  const directory = tiff + (little ? file.readUInt32LE(tiff + 4) : file.readUInt32BE(tiff + 4));
  if (directory + 2 > end) return 1;
  for (let entry = directory + 2, left = u16(directory); left > 0 && entry + 12 <= end; left--, entry += 12) {
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

function pngOrientation(file: Buffer): number {
  let offset = 8;
  while (offset + 12 <= file.length) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("latin1", offset + 4, offset + 8);
    const data = offset + 8;
    const end = Math.min(file.length, data + length);
    if (type === "IDAT" || type === "IEND") return 1;
    if (type === "eXIf") return tiffOrientation(file, data, end);
    offset = data + length + 4;
  }
  return 1;
}

function isAnimatedGif(file: Buffer): boolean {
  if (file.length < 13) return false;
  const flags = file[10] ?? 0;
  let offset = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  let frames = 0;
  const skipSubBlocks = (start: number) => {
    let at = start;
    while (at < file.length) {
      const size = file[at] ?? 0;
      at += 1;
      if (size === 0) return at;
      at += size;
    }
    return at;
  };
  while (offset < file.length) {
    const block = file[offset];
    if (block === 0x3b) break;
    if (block === 0x21) {
      offset = skipSubBlocks(offset + 2);
      continue;
    }
    if (block !== 0x2c || offset + 10 > file.length) break;
    frames += 1;
    if (frames > 1) return true;
    const local = file[offset + 9] ?? 0;
    offset += 10 + (local & 0x80 ? 3 * 2 ** ((local & 0x07) + 1) : 0);
    offset = skipSubBlocks(offset + 1);
  }
  return false;
}

function webpFacts(file: Buffer): { orientation: number; animated: boolean } {
  if (file.toString("latin1", 12, 16) !== "VP8X") return { orientation: 1, animated: false };
  const flags = file[20] ?? 0;
  const animated = (flags & 0x02) !== 0;
  if ((flags & 0x08) === 0) return { orientation: 1, animated };
  let offset = 12;
  while (offset + 8 <= file.length) {
    const type = file.toString("latin1", offset, offset + 4);
    const length = file.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (type === "EXIF") {
      const end = Math.min(file.length, data + length);
      const tiff = file.toString("latin1", data, data + 6) === "Exif\0\0" ? data + 6 : data;
      return { orientation: tiffOrientation(file, tiff, end), animated };
    }
    offset = data + length + (length % 2);
  }
  return { orientation: 1, animated };
}

const KEPT_JPEG_MARKERS = new Set([0xe0, 0xe2, 0xee]);
const DROPPED_PNG_CHUNKS = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

export function stripImageMetadata(file: Buffer): Buffer {
  if (file[0] === 0xff && file[1] === 0xd8) return stripJpegMetadata(file);
  if (file.length >= 8 && file.subarray(0, 8).equals(PNG_SIGNATURE)) return stripPngMetadata(file);
  return file;
}

function stripJpegMetadata(file: Buffer): Buffer {
  const parts: Buffer[] = [file.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= file.length) {
    if (file[offset] !== 0xff) return file;
    const marker = file[offset + 1] ?? 0;
    if (marker === 0xda) break;
    const end = offset + 2 + file.readUInt16BE(offset + 2);
    if (end > file.length) return file;
    const metadata = (marker >= 0xe0 && marker <= 0xef && !KEPT_JPEG_MARKERS.has(marker)) || marker === 0xfe;
    if (!metadata) parts.push(file.subarray(offset, end));
    offset = end;
  }
  parts.push(file.subarray(offset));
  return Buffer.concat(parts);
}

function stripPngMetadata(file: Buffer): Buffer {
  const parts: Buffer[] = [file.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= file.length) {
    const length = file.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > file.length) return file;
    if (!DROPPED_PNG_CHUNKS.has(file.toString("latin1", offset + 4, offset + 8)))
      parts.push(file.subarray(offset, end));
    offset = end;
  }
  return Buffer.concat(parts);
}

function fitted(
  bytes: Buffer,
  mimeType: string,
  size: { width: number; height: number },
  source: { width: number; height: number },
  changed: boolean,
): FittedImage {
  const base64 = bytes.toString("base64");
  return {
    dataUrl: `data:${mimeType};base64,${base64}`,
    mimeType,
    base64,
    width: size.width,
    height: size.height,
    sourceWidth: source.width,
    sourceHeight: source.height,
    changed,
  };
}

function accepts(limit: ImageLimit, mimeType: string): boolean {
  return limit.accepts.some((accepted) => accepted === mimeType);
}

function keepsTransparency(mimeType: RasterImageMimeType): boolean {
  return mimeType === "image/png" || mimeType === "image/gif" || mimeType === "image/webp";
}

const noConverter = () =>
  new ImageFitError({ reason: "convertFailed", detail: "This Marion Agent has no image converter." });

const fitImageEffect = Effect.fn("ImageFit.fit")(function* (file: Buffer, limit: ImageLimit, codec: ImageCodec | null) {
  const facts = imageFacts(file);
  if (!facts)
    return yield* new ImageFitError({
      reason: "unsupported",
      detail: "The file is not a PNG, JPEG, GIF, WebP, HEIC, HEIF or AVIF image.",
    });
  const stored =
    facts.width !== null && facts.height !== null
      ? { width: facts.width, height: facts.height }
      : codec
        ? yield* codec.probe(file, facts.mimeType)
        : yield* noConverter();
  const pixels = stored.width * stored.height;
  if (pixels === 0) return yield* new ImageFitError({ reason: "unsupported", detail: "The image has no pixels." });
  if (pixels > IMAGE_MAX_PIXELS)
    return yield* new ImageFitError({ reason: "tooLarge", detail: `The image has ${pixels} pixels.` });
  const shownSize = (orientation: number) =>
    orientation >= 5 ? { width: stored.height, height: stored.width } : stored;
  const source = shownSize(facts.orientation);
  const longEdge = Math.max(stored.width, stored.height);
  if (
    accepts(limit, facts.mimeType) &&
    !facts.animated &&
    facts.orientation === 1 &&
    longEdge <= limit.maxEdge &&
    file.length <= limit.maxBytes
  )
    return fitted(file, facts.mimeType, source, source, false);
  if (!codec) return yield* noConverter();
  let format: OutputFormat = keepsTransparency(facts.mimeType) && accepts(limit, "image/png") ? "png" : "jpeg";
  let edge = Math.min(limit.maxEdge, longEdge);
  let quality = FIRST_JPEG_QUALITY;
  let lastBytes = 0;
  for (let attempt = 0; attempt < FIT_ATTEMPTS; attempt++) {
    const result = yield* codec.convert(file, facts.mimeType, {
      format,
      maxEdge: edge < longEdge ? edge : null,
      orientation: facts.orientation,
      quality,
    });
    const converted = stripImageMetadata(result.bytes);
    lastBytes = converted.length;
    if (converted.length <= limit.maxBytes) {
      const size = imageSizeFromBytes(converted);
      if (!size)
        return yield* new ImageFitError({ reason: "convertFailed", detail: "The converted image cannot be read." });
      return fitted(
        converted,
        format === "png" ? "image/png" : "image/jpeg",
        size,
        shownSize(result.orientation),
        true,
      );
    }
    if (format === "png") {
      format = "jpeg";
      continue;
    }
    edge = Math.max(1, Math.floor(edge * Math.max(0.5, Math.sqrt(limit.maxBytes / converted.length) * 0.9)));
    quality = Math.max(LOWEST_JPEG_QUALITY, quality - 10);
  }
  return yield* new ImageFitError({
    reason: "tooLarge",
    detail: `The smallest copy has ${lastBytes} bytes. The limit is ${limit.maxBytes} bytes.`,
  });
});

export function imageFitter(codec: ImageCodec | null): ImageFitter {
  return (bytes, target) =>
    fitImageEffect(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), IMAGE_LIMITS[target], codec);
}

const runSips = (args: readonly string[], deadlineMs: number) =>
  Effect.callback<string, ImageFitError>((resume) => {
    const child = execFile(
      SIPS_PATH,
      args,
      { timeout: deadlineMs, killSignal: "SIGKILL", maxBuffer: SIPS_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (!error) {
          resume(Effect.succeed(stdout));
          return;
        }
        const timedOut = error.killed === true || error.signal === "SIGKILL";
        resume(
          Effect.fail(
            new ImageFitError({
              reason: "convertFailed",
              detail: timedOut
                ? `sips did not finish in ${deadlineMs} ms.`
                : `sips failed: ${(stderr || error.message).trim().slice(0, 300)}`,
            }),
          ),
        );
      },
    );
    return Effect.sync(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
  });

const SIPS_INPUT_EXTENSIONS: Readonly<Record<RasterImageMimeType, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
};

const ORIENTATION_STEPS: Readonly<Record<number, ReadonlyArray<readonly string[]>>> = {
  2: [["-f", "horizontal"]],
  3: [["-r", "180"]],
  4: [["-f", "vertical"]],
  5: [
    ["-r", "90"],
    ["-f", "horizontal"],
  ],
  6: [["-r", "90"]],
  7: [
    ["-r", "90"],
    ["-f", "vertical"],
  ],
  8: [["-r", "270"]],
};

const withTemporaryFolder = <A>(
  root: string,
  use: (folder: string) => Effect.Effect<A, ImageFitError>,
): Effect.Effect<A, ImageFitError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => mkdtemp(join(root, "marion-image-")),
      catch: (cause) =>
        new ImageFitError({ reason: "convertFailed", detail: `No temporary folder: ${String(toLogValue(cause))}` }),
    }),
    use,
    (folder) =>
      Effect.tryPromise(() => rm(folder, { recursive: true, force: true })).pipe(
        Effect.catch((cause) =>
          Effect.sync(() => logger.warn("A temporary image folder was not removed.", { cause: toLogValue(cause) })),
        ),
      ),
  );

const fileCall = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new ImageFitError({ reason: "convertFailed", detail: String(toLogValue(cause)) }),
  });

export interface SipsCodecOptions {
  readonly deadlineMs?: number;
  readonly temporaryRoot?: string;
}

export function sipsImageCodec(options: SipsCodecOptions = {}): ImageCodec {
  const deadlineMs = options.deadlineMs ?? SIPS_DEADLINE_MS;
  const root = options.temporaryRoot ?? tmpdir();
  return {
    probe: (file, mimeType) =>
      withTemporaryFolder(root, (folder) =>
        Effect.gen(function* () {
          const input = join(folder, `source.${SIPS_INPUT_EXTENSIONS[mimeType]}`);
          yield* fileCall(() => writeFile(input, file, { mode: 0o600 }));
          const output = yield* runSips(["-g", "pixelWidth", "-g", "pixelHeight", input], deadlineMs);
          const width = Number(/pixelWidth:\s*(\d+)/u.exec(output)?.[1] ?? 0);
          const height = Number(/pixelHeight:\s*(\d+)/u.exec(output)?.[1] ?? 0);
          if (width <= 0 || height <= 0)
            return yield* new ImageFitError({ reason: "unsupported", detail: "sips cannot read the image size." });
          return { width, height };
        }),
      ),
    convert: (file, mimeType, request) =>
      withTemporaryFolder(root, (folder) =>
        Effect.gen(function* () {
          const input = join(folder, `source.${SIPS_INPUT_EXTENSIONS[mimeType]}`);
          const output = join(folder, `fitted.${request.format === "png" ? "png" : "jpg"}`);
          yield* fileCall(() => writeFile(input, file, { mode: 0o600 }));
          yield* runSips(
            [
              "-s",
              "format",
              request.format,
              ...(request.format === "jpeg" ? ["-s", "formatOptions", String(request.quality)] : []),
              ...(request.maxEdge === null ? [] : ["-Z", String(request.maxEdge)]),
              input,
              "--out",
              output,
            ],
            deadlineMs,
          );
          const converted = yield* fileCall(() => readFile(output));
          const orientation =
            request.orientation !== 1
              ? request.orientation
              : request.format === "jpeg"
                ? jpegFacts(converted).orientation
                : pngOrientation(converted);
          const steps = ORIENTATION_STEPS[orientation];
          if (!steps) return { bytes: converted, orientation: 1 };
          const keepQuality = request.format === "jpeg" ? ["-s", "formatOptions", String(request.quality)] : [];
          for (const step of steps) yield* runSips([...keepQuality, ...step, output, "--out", output], deadlineMs);
          return { bytes: yield* fileCall(() => readFile(output)), orientation };
        }),
      ),
  };
}

export type PreparedImage =
  | { readonly kind: "image"; readonly image: FittedImage }
  | { readonly kind: "problem"; readonly message: string };

function problemMessage(name: string, error: ImageFitError): string {
  if (error.reason === "unsupported") return sourceText("error.attachment.imageUnsupported", { name });
  if (error.reason === "tooLarge") return sourceText("error.attachment.imageTooLarge", { name });
  return sourceText("error.attachment.imageConvertFailed", { name });
}

export const prepareImageFile = Effect.fn("ImageFit.prepareImageFile")(function* (
  path: string,
  target: ImageTarget,
  fitImage: ImageFitter | null | undefined,
) {
  const name = basename(path);
  const read = yield* Effect.result(
    Effect.tryPromise(async () => {
      const { size } = await stat(path);
      if (size === 0 || size > READ_IMAGE_MAX_FILE_BYTES) return size;
      return readFile(path);
    }),
  );
  if (Result.isFailure(read)) {
    logger.warn("An attached image could not be read.", { target, cause: toLogValue(read.failure) });
    return { kind: "problem", message: sourceText("error.attachment.imageNotFound", { name }) } as const;
  }
  const bytes = read.success;
  if (typeof bytes === "number") {
    logger.warn("An attached image has a size that the model cannot take.", { target, bytes });
    return {
      kind: "problem",
      message: sourceText(bytes === 0 ? "error.attachment.imageEmpty" : "error.attachment.imageTooLarge", { name }),
    } as const;
  }
  const fitted = yield* Effect.result((fitImage ?? imageFitter(null))(bytes, target));
  if (Result.isSuccess(fitted)) return { kind: "image", image: fitted.success } as const;
  logger.warn("An attached image could not be made ready for the model.", {
    target,
    reason: fitted.failure.reason,
    detail: fitted.failure.detail,
  });
  return { kind: "problem", message: problemMessage(name, fitted.failure) } as const;
});

export function imageProblemWarning(threadId: string, turnId: string | null, message: string) {
  return { method: "warning", params: { threadId, ...(turnId ? { turnId } : {}), message } };
}
