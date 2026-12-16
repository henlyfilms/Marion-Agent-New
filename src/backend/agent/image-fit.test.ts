import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type ImageCodec,
  imageFitter,
  imageProblemWarning,
  jpegFacts,
  PNG_SIGNATURE,
  prepareImageFile,
  sipsImageCodec,
} from "./image-fit";
import { IMAGE_LIMITS, IMAGE_MAX_PIXELS } from "./image-limits";
import { ImageFitError, READ_IMAGE_MAX_FILE_BYTES } from "./image-reader";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-image-fit-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}

function pngBytes(width: number, height: number, extra: Buffer[] = [], pixels: Buffer | null = null): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    ...extra,
    chunk("IDAT", pixels ?? deflateSync(Buffer.alloc(1))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngOfSize(width: number, height: number, totalBytes: number): Buffer {
  const base = pngBytes(width, height).length;
  const padding = totalBytes - base - 12;
  return pngBytes(width, height, [chunk("zzZz", Buffer.alloc(padding))]);
}

function orientationBlock(orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("MM", 0, "latin1");
  tiff.writeUInt16BE(0x2a, 2);
  tiff.writeUInt32BE(8, 4);
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x0112, 10);
  tiff.writeUInt16BE(3, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt16BE(orientation, 18);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, 0xe1]), length, payload]);
}

function jpegSegment(marker: number, payload: Buffer): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(payload.length + 2);
  return Buffer.concat([Buffer.from([0xff, marker]), length, payload]);
}

function jpegBytes(width: number, height: number, segments: Buffer[] = []): Buffer {
  const frame = Buffer.alloc(15);
  frame[0] = 8;
  frame.writeUInt16BE(height, 1);
  frame.writeUInt16BE(width, 3);
  frame[5] = 3;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...segments,
    jpegSegment(0xc0, frame),
    jpegSegment(0xda, Buffer.from([0, 1, 2])),
    Buffer.from([0x11, 0x22, 0xff, 0xd9]),
  ]);
}

function gifBytes(frames: number): Buffer {
  const header = Buffer.alloc(13);
  header.write("GIF89a", 0, "latin1");
  header.writeUInt16LE(10, 6);
  header.writeUInt16LE(10, 8);
  const frame = Buffer.concat([Buffer.from([0x2c]), Buffer.alloc(9), Buffer.from([0x02, 0x00])]);
  return Buffer.concat([header, ...Array.from({ length: frames }, () => frame), Buffer.from([0x3b])]);
}

interface ConvertCall {
  format: string;
  maxEdge: number | null;
  orientation: number;
  quality: number;
  mimeType: string;
}

function recordingCodec(results: (call: number) => Buffer, orientation = 1) {
  const calls: ConvertCall[] = [];
  const probes: string[] = [];
  const codec: ImageCodec = {
    probe: (_file, mimeType) => {
      probes.push(mimeType);
      return Effect.succeed({ width: 4000, height: 3000 });
    },
    convert: (_file, mimeType, request) => {
      calls.push({ ...request, mimeType });
      return Effect.succeed({ bytes: results(calls.length), orientation });
    },
  };
  return { codec, calls, probes };
}

const SMALL_PNG = pngBytes(100, 50);
const SMALL_JPEG = jpegBytes(120, 80);

async function fitImage(bytes: Buffer, target: keyof typeof IMAGE_LIMITS, codec: ImageCodec | null) {
  return Effect.runPromise(imageFitter(codec)(bytes, target));
}

async function fitFailure(
  bytes: Buffer,
  target: keyof typeof IMAGE_LIMITS,
  codec: ImageCodec | null,
): Promise<ImageFitError> {
  return Effect.runPromise(Effect.flip(imageFitter(codec)(bytes, target)));
}

it("reads size and orientation of a JPEG", () => {
  expect(jpegFacts(jpegBytes(640, 480))).toEqual({ orientation: 1, pixels: 307_200, width: 640, height: 480 });
  expect(jpegFacts(jpegBytes(640, 480, [orientationBlock(6)]))).toMatchObject({ orientation: 6, width: 640 });
  expect(jpegFacts(jpegBytes(640, 480, [orientationBlock(9)])).orientation).toBe(1);
  expect(jpegFacts(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toEqual({
    orientation: 1,
    pixels: 0,
    width: null,
    height: null,
  });
});

it("returns an image that already fits without a codec and without a change", async () => {
  const result = await fitImage(SMALL_PNG, "claude", null);
  expect(result).toMatchObject({
    mimeType: "image/png",
    width: 100,
    height: 50,
    sourceWidth: 100,
    sourceHeight: 50,
    changed: false,
    base64: SMALL_PNG.toString("base64"),
  });
  expect(result.dataUrl).toBe(`data:image/png;base64,${SMALL_PNG.toString("base64")}`);
});

it("keeps an image of exactly the edge limit and converts one pixel more", async () => {
  const limit = IMAGE_LIMITS.claude;
  expect((await fitImage(pngBytes(limit.maxEdge, 10), "claude", null)).changed).toBe(false);
  expect((await fitImage(pngBytes(10, limit.maxEdge), "claude", null)).changed).toBe(false);
  expect((await fitFailure(pngBytes(limit.maxEdge + 1, 10), "claude", null)).reason).toBe("convertFailed");
  const { codec, calls } = recordingCodec(() => SMALL_PNG);
  const result = await fitImage(pngBytes(limit.maxEdge + 1, 10), "claude", codec);
  expect(result.changed).toBe(true);
  expect(calls[0]).toMatchObject({ maxEdge: limit.maxEdge });
});

it("keeps a file of exactly the byte limit and converts one byte more", async () => {
  const limit = IMAGE_LIMITS.claude;
  const exact = pngOfSize(100, 100, limit.maxBytes);
  expect(exact.length).toBe(limit.maxBytes);
  expect((await fitImage(exact, "claude", null)).changed).toBe(false);
  const over = pngOfSize(100, 100, limit.maxBytes + 1);
  const { codec, calls } = recordingCodec(() => SMALL_PNG);
  expect((await fitImage(over, "claude", codec)).changed).toBe(true);
  expect(calls[0]).toMatchObject({ format: "png", maxEdge: null });
});

it("uses the limits of the target", async () => {
  const wide = pngBytes(2000, 100);
  expect((await fitImage(wide, "codex", null)).changed).toBe(false);
  expect((await fitFailure(wide, "claude", null)).reason).toBe("convertFailed");
  expect((await fitImage(wide, "tool", null)).changed).toBe(false);
  expect((await fitFailure(pngBytes(2049, 10), "tool", null)).reason).toBe("convertFailed");
});

it("converts a format that the target does not take", async () => {
  const { codec, calls } = recordingCodec(() => SMALL_JPEG);
  const result = await fitImage(gifBytes(1), "ollama", codec);
  expect(result).toMatchObject({ changed: true, mimeType: "image/png" });
  expect(calls[0]).toMatchObject({ mimeType: "image/gif", format: "png" });
  expect((await fitImage(gifBytes(1), "claude", null)).mimeType).toBe("image/gif");
});

it("converts an animated GIF and keeps a single-frame GIF", async () => {
  expect((await fitImage(gifBytes(1), "claude", null)).changed).toBe(false);
  const { codec, calls } = recordingCodec(() => SMALL_PNG);
  expect((await fitImage(gifBytes(2), "claude", codec)).changed).toBe(true);
  expect(calls).toHaveLength(1);
  expect((await fitFailure(gifBytes(3), "claude", null)).reason).toBe("convertFailed");
});

it("uses a JPEG copy for a JPEG source and a PNG copy for a source with transparency", async () => {
  const wideJpeg = jpegBytes(3000, 100);
  const jpeg = recordingCodec(() => SMALL_JPEG);
  const jpegResult = await fitImage(wideJpeg, "claude", jpeg.codec);
  expect(jpeg.calls[0]).toMatchObject({ format: "jpeg", quality: 85, maxEdge: 1568 });
  expect(jpegResult.mimeType).toBe("image/jpeg");
  const png = recordingCodec(() => SMALL_PNG);
  const pngResult = await fitImage(pngBytes(3000, 100), "claude", png.codec);
  expect(png.calls[0]).toMatchObject({ format: "png" });
  expect(pngResult.mimeType).toBe("image/png");
});

it("falls back to JPEG for a PNG when the target does not take PNG", async () => {
  const { codec, calls } = recordingCodec(() => SMALL_JPEG);
  await fitImage(pngBytes(3000, 100), "claude", codec);
  expect(calls[0]?.format).toBe("png");
  const limited = recordingCodec(() => SMALL_JPEG);
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic", "latin1"), Buffer.alloc(12)]);
  const result = await fitImage(heic, "tool", limited.codec);
  expect(limited.probes).toEqual(["image/heic"]);
  expect(limited.calls[0]).toMatchObject({ format: "jpeg", mimeType: "image/heic" });
  expect(result.changed).toBe(true);
});

it("turns the sizes of a rotated JPEG and sends a changed copy", async () => {
  const rotated = jpegBytes(300, 200, [orientationBlock(6)]);
  const { codec, calls } = recordingCodec(() => SMALL_JPEG, 6);
  const result = await fitImage(rotated, "claude", codec);
  expect(calls[0]).toMatchObject({ orientation: 6, maxEdge: null });
  expect(result).toMatchObject({ sourceWidth: 200, sourceHeight: 300, changed: true, width: 120, height: 80 });
  const upright = recordingCodec(() => SMALL_JPEG, 1);
  expect((await fitImage(rotated, "claude", upright.codec)).sourceWidth).toBe(300);
});

it("rejects a rotated image without a codec", async () => {
  expect((await fitFailure(jpegBytes(300, 200, [orientationBlock(3)]), "claude", null)).reason).toBe("convertFailed");
});

it("rejects a file that is not an image", async () => {
  const error = await fitFailure(Buffer.from("plain text, not an image"), "claude", null);
  expect(error.reason).toBe("unsupported");
  expect((await fitFailure(Buffer.alloc(0), "claude", null)).reason).toBe("unsupported");
});

it("asks the codec for the size when the header has none and rejects an image without pixels", async () => {
  const headerless = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]), Buffer.alloc(4)]);
  const probing = recordingCodec(() => SMALL_JPEG);
  await fitImage(headerless, "claude", probing.codec);
  expect(probing.probes).toEqual(["image/jpeg"]);
  const empty: ImageCodec = { ...probing.codec, probe: () => Effect.succeed({ width: 0, height: 10 }) };
  expect((await fitFailure(headerless, "claude", empty)).reason).toBe("unsupported");
  expect((await fitFailure(headerless, "claude", null)).reason).toBe("convertFailed");
});

it("accepts exactly the pixel limit and rejects one pixel more", async () => {
  const exact = pngBytes(12_000, IMAGE_MAX_PIXELS / 12_000);
  const { codec } = recordingCodec(() => SMALL_PNG);
  expect((await fitImage(exact, "claude", codec)).changed).toBe(true);
  const over = await fitFailure(pngBytes(12_000, IMAGE_MAX_PIXELS / 12_000 + 1), "claude", codec);
  expect(over.reason).toBe("tooLarge");
  expect(over.detail).toContain(String(IMAGE_MAX_PIXELS + 12_000));
});

it("tries a PNG copy, then smaller JPEG copies with falling quality, and gives up after five tries", async () => {
  const tooBig = Buffer.alloc(IMAGE_LIMITS.claude.maxBytes * 2);
  const { codec, calls } = recordingCodec(() => tooBig);
  const error = await fitFailure(pngBytes(4000, 1000), "claude", codec);
  expect(error.reason).toBe("tooLarge");
  expect(error.detail).toContain(String(tooBig.length));
  expect(calls.map((call) => call.format)).toEqual(["png", "jpeg", "jpeg", "jpeg", "jpeg"]);
  expect(calls.map((call) => call.quality)).toEqual([85, 85, 75, 65, 60]);
  const edges = calls.map((call) => call.maxEdge);
  expect(edges[0]).toBe(1568);
  expect(edges[1]).toBe(1568);
  for (let index = 2; index < edges.length; index++) expect(edges[index]).toBeLessThan(edges[index - 1] ?? 0);
});

it("stops at the first copy that fits and removes metadata from it", async () => {
  const withText = pngBytes(60, 40, [
    chunk("tEXt", Buffer.from("Comment\0secret", "latin1")),
    chunk("tIME", Buffer.alloc(7)),
  ]);
  const { codec, calls } = recordingCodec((call) =>
    call === 1 ? Buffer.alloc(IMAGE_LIMITS.claude.maxBytes + 1) : withText,
  );
  const result = await fitImage(pngBytes(4000, 1000), "claude", codec);
  expect(calls).toHaveLength(2);
  const bytes = Buffer.from(result.base64, "base64");
  expect(bytes.includes(Buffer.from("tEXt"))).toBe(false);
  expect(bytes.includes(Buffer.from("tIME"))).toBe(false);
  expect(bytes.includes(Buffer.from("IDAT"))).toBe(true);
  expect(result).toMatchObject({ width: 60, height: 40, mimeType: "image/jpeg" });
});

it("accepts a converted copy of exactly the byte limit", async () => {
  const exact = pngOfSize(60, 40, IMAGE_LIMITS.claude.maxBytes);
  const { codec, calls } = recordingCodec(() => exact);
  const result = await fitImage(pngBytes(4000, 1000), "claude", codec);
  expect(calls).toHaveLength(1);
  expect(result.mimeType).toBe("image/png");
});

it("removes EXIF and comments from a converted JPEG but keeps the colour profile", async () => {
  const icc = jpegSegment(0xe2, Buffer.from("ICC_PROFILE"));
  const jfif = jpegSegment(0xe0, Buffer.from("JFIF"));
  const comment = jpegSegment(0xfe, Buffer.from("a comment"));
  const converted = jpegBytes(50, 40, [jfif, orientationBlock(6), icc, comment]);
  const { codec } = recordingCodec(() => converted);
  const result = await fitImage(jpegBytes(4000, 100), "claude", codec);
  const bytes = Buffer.from(result.base64, "base64");
  expect(bytes.includes(Buffer.from("Exif"))).toBe(false);
  expect(bytes.includes(Buffer.from("a comment"))).toBe(false);
  expect(bytes.includes(Buffer.from("ICC_PROFILE"))).toBe(true);
  expect(bytes.includes(Buffer.from("JFIF"))).toBe(true);
  expect(jpegFacts(bytes)).toMatchObject({ width: 50, height: 40, orientation: 1 });
});

it("fails when the converted copy has no readable size", async () => {
  const { codec } = recordingCodec(() => Buffer.from("not an image"));
  const error = await fitFailure(pngBytes(4000, 1000), "claude", codec);
  expect(error).toMatchObject({ reason: "convertFailed", detail: "The converted image cannot be read." });
});

it("passes on an error of the codec", async () => {
  const failing: ImageCodec = {
    probe: () => Effect.succeed({ width: 1, height: 1 }),
    convert: () => Effect.fail(new ImageFitError({ reason: "convertFailed", detail: "boom" })),
  };
  const error = await fitFailure(pngBytes(4000, 1000), "claude", failing);
  expect(error.detail).toBe("boom");
});

async function prepare(path: string, codec: ImageCodec | null = null) {
  return Effect.runPromise(prepareImageFile(path, "claude", imageFitter(codec)));
}

it("prepares an image file from disk", async () => {
  const path = join(root, "photo.png");
  await writeFile(path, SMALL_PNG);
  const result = await prepare(path);
  expect(result.kind).toBe("image");
  if (result.kind === "image") expect(result.image.base64).toBe(SMALL_PNG.toString("base64"));
  const defaultFitter = await Effect.runPromise(prepareImageFile(path, "claude", undefined));
  expect(defaultFitter.kind).toBe("image");
});

it("reports a problem for a missing, empty or unsupported file", async () => {
  const empty = join(root, "empty.png");
  const text = join(root, "notes.txt");
  await writeFile(empty, "");
  await writeFile(text, "hello");
  expect(await prepare(join(root, "missing.png"))).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageNotFound", { name: "missing.png" }),
  });
  expect(await prepare(empty)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageEmpty", { name: "empty.png" }),
  });
  expect(await prepare(text)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageUnsupported", { name: "notes.txt" }),
  });
  expect(await prepare(root)).toMatchObject({ kind: "problem" });
});

it("reports a too large file without reading it, and reads a file of exactly the limit", async () => {
  const tooLarge = join(root, "huge.png");
  await writeFile(tooLarge, "");
  await truncate(tooLarge, READ_IMAGE_MAX_FILE_BYTES + 1);
  expect(await prepare(tooLarge)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageTooLarge", { name: "huge.png" }),
  });
  const atLimit = join(root, "limit.png");
  await writeFile(atLimit, "");
  await truncate(atLimit, READ_IMAGE_MAX_FILE_BYTES);
  expect(await prepare(atLimit)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageUnsupported", { name: "limit.png" }),
  });
});

it("reports the conversion problem that matches the reason", async () => {
  const path = join(root, "wide.png");
  await writeFile(path, pngBytes(4000, 1000));
  expect(await prepare(path)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageConvertFailed", { name: "wide.png" }),
  });
  const tooBig = recordingCodec(() => Buffer.alloc(IMAGE_LIMITS.claude.maxBytes + 1));
  expect(await prepare(path, tooBig.codec)).toEqual({
    kind: "problem",
    message: sourceText("error.attachment.imageTooLarge", { name: "wide.png" }),
  });
});

it("builds a warning for a turn and leaves out an empty turn id", () => {
  expect(imageProblemWarning("thread-1", "turn-1", "Text.")).toEqual({
    method: "warning",
    params: { threadId: "thread-1", turnId: "turn-1", message: "Text." },
  });
  expect(imageProblemWarning("thread-1", null, "Text.")).toEqual({
    method: "warning",
    params: { threadId: "thread-1", message: "Text." },
  });
});

const SIPS_AVAILABLE = existsSync("/usr/bin/sips");

it.skipIf(!SIPS_AVAILABLE)("shrinks a real PNG with sips and removes its temporary folders", async () => {
  const width = 3000;
  const height = 100;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x7f);
  for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0;
  const source = pngBytes(width, height, [], deflateSync(rows));
  const codec = sipsImageCodec({ temporaryRoot: root });
  const result = await fitImage(source, "claude", codec);
  expect(result).toMatchObject({ changed: true, mimeType: "image/png", width: 1568, sourceWidth: 3000 });
  expect(await readdir(root)).toEqual([]);
});

it.skipIf(!SIPS_AVAILABLE)("fails with a clear error when sips cannot read the file", async () => {
  const garbage = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic", "latin1"), Buffer.alloc(40)]);
  const error = await fitFailure(garbage, "claude", sipsImageCodec({ temporaryRoot: root }));
  expect(["convertFailed", "unsupported"]).toContain(error.reason);
  expect(await readdir(root)).toEqual([]);
});
