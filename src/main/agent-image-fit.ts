import { Effect } from "effect";
import { type NativeImage, nativeImage } from "electron";
import { type ImageCodec, imageFitter, PNG_SIGNATURE, sipsImageCodec } from "../backend/agent/image-fit";
import { IMAGE_MAX_PIXELS } from "../backend/agent/image-limits";
import { ImageFitError, type ImageFitter } from "../backend/agent/image-reader";

export { jpegFacts, PNG_SIGNATURE } from "../backend/agent/image-fit";

const SCREENSHOT_JPEG_QUALITY = 85;

const STORED_PIXEL: Record<number, (x: number, y: number, width: number, height: number) => [number, number]> = {
  2: (x, y, width) => [width - 1 - x, y],
  3: (x, y, width, height) => [width - 1 - x, height - 1 - y],
  4: (x, y, _width, height) => [x, height - 1 - y],
  5: (x, y) => [y, x],
  6: (x, y, _width, height) => [y, height - 1 - x],
  7: (x, y, width, height) => [width - 1 - y, height - 1 - x],
  8: (x, y, width) => [width - 1 - y, x],
};

export function compactScreenshot(png: Buffer): Buffer | null {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (png.readUInt32BE(16) * png.readUInt32BE(20) > IMAGE_MAX_PIXELS) return null;
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty() || hasNoVisiblePixel(image.toBitmap())) return null;
  const jpeg = image.toJPEG(SCREENSHOT_JPEG_QUALITY);
  return jpeg.length > 0 && jpeg.length < png.length ? jpeg : null;
}

function hasNoVisiblePixel(bitmap: Buffer): boolean {
  for (let index = 3; index < bitmap.length; index += 4) if (bitmap[index] !== 0) return false;
  return true;
}

const nativeImageCodec: ImageCodec = {
  probe: (_file, mimeType) =>
    Effect.fail(new ImageFitError({ reason: "convertFailed", detail: `This system cannot open ${mimeType} images.` })),
  convert: (file, mimeType, request) =>
    Effect.gen(function* () {
      if (mimeType !== "image/jpeg" && mimeType !== "image/png")
        return yield* new ImageFitError({
          reason: "convertFailed",
          detail: `This system cannot convert ${mimeType} images.`,
        });
      const source = nativeImage.createFromBuffer(file);
      if (source.isEmpty())
        return yield* new ImageFitError({ reason: "unsupported", detail: "The image data cannot be decoded." });
      const { width, height } = source.getSize();
      const scale = request.maxEdge === null ? 1 : Math.min(1, request.maxEdge / Math.max(width, height));
      const resized =
        scale < 1
          ? source.resize({
              width: Math.max(1, Math.round(width * scale)),
              height: Math.max(1, Math.round(height * scale)),
              quality: "good",
            })
          : source;
      const shown = upright(resized, request.orientation);
      return {
        bytes: request.format === "png" ? shown.toPNG() : shown.toJPEG(request.quality),
        orientation: request.orientation,
      };
    }),
};

export const fitImageForAgent: ImageFitter = imageFitter(
  process.platform === "darwin" ? sipsImageCodec() : nativeImageCodec,
);

export function upright(image: NativeImage, orientation: number): NativeImage {
  const storedPixel = STORED_PIXEL[orientation];
  if (!storedPixel) return image;
  const { width, height } = image.getSize();
  const bitmap = image.toBitmap();
  const stored = new Uint32Array(bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.byteLength));
  const outWidth = orientation >= 5 ? height : width;
  const outHeight = orientation >= 5 ? width : height;
  const pixels = new Uint32Array(stored.length);
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const [storedX, storedY] = storedPixel(x, y, width, height);
      pixels[y * outWidth + x] = stored[storedY * width + storedX] ?? 0;
    }
  }
  return nativeImage.createFromBitmap(Buffer.from(pixels.buffer), { width: outWidth, height: outHeight });
}
