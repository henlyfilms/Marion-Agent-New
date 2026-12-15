import { isDynamicRecord } from "@marion/contracts/runtime-values";

export type HostAppearance = "light" | "soft" | "dark";

export interface MarionCodeOpenTarget {
  readonly seq: number;
  readonly workspaceRoot: string;
  readonly threadId: string | null;
}

export type HostToMarionCodeMessage =
  | { readonly type: "marion-code:set-theme"; readonly appearance: HostAppearance }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | { readonly type: "marion-code:open-thread"; readonly workspaceRoot: string; readonly threadId: string }
  | { readonly type: "marion-code:pick-folder-result"; readonly requestId: string; readonly path: string | null }
  | { readonly type: "marion-code:focus" }
  | {
      readonly type: "marion-code:set-toggle-shortcut";
      readonly shortcut: {
        readonly code: string;
        readonly ctrl: boolean;
        readonly alt: boolean;
        readonly shift: boolean;
        readonly meta: boolean;
      };
    };

export type MarionCodeToHostMessage =
  | { readonly type: "marion-code:ready" }
  | { readonly type: "marion-code:toggle-host" }
  | { readonly type: "marion-code:open-external"; readonly url: string }
  | { readonly type: "marion-code:pick-folder"; readonly requestId: string; readonly initialPath?: string };

export function parseLoopbackOrigin(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

interface EmbeddedFrameUrlInput {
  readonly serverUrl: string;
  readonly appearance: HostAppearance;
  readonly hostOrigin: string;
  readonly target: MarionCodeOpenTarget | null;
}

export function embeddedFrameUrl(input: EmbeddedFrameUrlInput): string | null {
  if (parseLoopbackOrigin(input.serverUrl) === null) return null;
  const parsed = new URL(input.serverUrl);
  parsed.searchParams.set("embedded", "marion-agent");
  parsed.searchParams.set("appearance", input.appearance);
  parsed.searchParams.set("hostOrigin", input.hostOrigin);
  if (input.target) {
    parsed.searchParams.set("openWorkspace", input.target.workspaceRoot);
    if (input.target.threadId) parsed.searchParams.set("openThread", input.target.threadId);
  }
  return parsed.toString();
}

export function openTargetMessage(target: MarionCodeOpenTarget): HostToMarionCodeMessage {
  return target.threadId
    ? { type: "marion-code:open-thread", workspaceRoot: target.workspaceRoot, threadId: target.threadId }
    : { type: "marion-code:open-workspace", workspaceRoot: target.workspaceRoot };
}

export function messageForReadyFrame(
  target: MarionCodeOpenTarget,
  frameUrlTargetSeq: number | null,
): HostToMarionCodeMessage | null {
  return target.seq === frameUrlTargetSeq ? null : openTargetMessage(target);
}

export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function decodeFrameMessage(value: unknown): MarionCodeToHostMessage | null {
  if (!isDynamicRecord(value)) return null;
  const type = typeof value.type === "string" ? value.type : undefined;
  if (type === "marion-code:ready") return { type: "marion-code:ready" };
  if (type === "marion-code:toggle-host") return { type: "marion-code:toggle-host" };
  if (type === "marion-code:open-external") {
    return typeof value.url === "string" ? { type: "marion-code:open-external", url: value.url } : null;
  }
  if (type === "marion-code:pick-folder") {
    if (typeof value.requestId !== "string" || value.requestId.length === 0) return null;
    return typeof value.initialPath === "string"
      ? { type: "marion-code:pick-folder", requestId: value.requestId, initialPath: value.initialPath }
      : { type: "marion-code:pick-folder", requestId: value.requestId };
  }
  return null;
}
