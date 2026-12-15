import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import { type Effect, Schema } from "effect";
import { z } from "zod";
import type { ImageTarget } from "./image-limits";

export const READ_IMAGE_MAX_FILE_BYTES = 100 * 1024 * 1024;

export const readImageToolShape = {
  path: z.string().min(1).max(INPUT_LIMITS.path).describe("An absolute path, or a path in your workspace."),
};

export const readImageToolSchema = z.strictObject(readImageToolShape);

export interface FittedImage {
  readonly dataUrl: string;
  readonly mimeType: string;
  readonly base64: string;
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly changed: boolean;
}

export class ImageFitError extends Schema.TaggedError<ImageFitError>()("ImageFitError", {
  reason: Schema.Literals(["unsupported", "tooLarge", "convertFailed"]),
  detail: Schema.String,
}) {}

export type ImageFitter = (bytes: Uint8Array, target: ImageTarget) => Effect.Effect<FittedImage, ImageFitError>;
