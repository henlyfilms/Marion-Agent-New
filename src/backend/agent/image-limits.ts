import type { RasterImageMimeType } from "@marion/contracts/attachment-files";

export const IMAGE_TARGETS = ["claude", "codex", "antigravity", "opencode", "acp", "ollama", "pi", "tool"] as const;

export type ImageTarget = (typeof IMAGE_TARGETS)[number];

type SentImageMimeType = Extract<RasterImageMimeType, "image/jpeg" | "image/png" | "image/gif" | "image/webp">;

export interface ImageLimit {
  readonly accepts: readonly SentImageMimeType[];
  readonly maxEdge: number;
  readonly maxBytes: number;
}

export const IMAGE_MAX_PIXELS = 120_000_000;

const COMMON_LIMIT: ImageLimit = {
  accepts: ["image/jpeg", "image/png", "image/gif", "image/webp"],
  maxEdge: 1568,
  maxBytes: 3_500_000,
};

export const IMAGE_LIMITS: Readonly<Record<ImageTarget, ImageLimit>> = {
  claude: COMMON_LIMIT,
  codex: { accepts: ["image/jpeg", "image/png", "image/gif", "image/webp"], maxEdge: 2048, maxBytes: 10_000_000 },
  antigravity: { accepts: ["image/jpeg", "image/png", "image/webp"], maxEdge: 3072, maxBytes: 7_000_000 },
  opencode: COMMON_LIMIT,
  acp: COMMON_LIMIT,
  ollama: { accepts: ["image/jpeg", "image/png"], maxEdge: 1568, maxBytes: 5_000_000 },
  pi: COMMON_LIMIT,
  tool: { accepts: ["image/jpeg", "image/png"], maxEdge: 2048, maxBytes: 3_000_000 },
};

export function acpImageTarget(provider: string) {
  if (provider === "antigravity") return "antigravity" as const;
  if (provider === "opencode") return "opencode" as const;
  return "acp" as const;
}
