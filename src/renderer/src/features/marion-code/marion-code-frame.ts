import {
  type ExternalSessionContinueInput,
  type ExternalSessionContinueResult,
  type ExternalSessionList,
  type ExternalSessionListInput,
  type ExternalSessionReadInput,
  type ExternalSessionThread,
  type ExternalSessionThreadInput,
  type ExternalSessionTranscript,
  type ExternalSessionUpdateInput,
  isExternalSessionContinueInput,
  isExternalSessionListInput,
  isExternalSessionReadInput,
  isExternalSessionThreadInput,
  isExternalSessionUpdateInput,
  parseExternalSessionId,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";

export type HostAppearance = "light" | "soft" | "dark";

export type MarionCodeOpenTarget =
  | {
      readonly seq: number;
      readonly workspaceRoot: string;
      readonly threadId: string | null;
    }
  | {
      readonly seq: number;
      readonly usagePrices: { readonly model: string | null };
    };

export interface WindowControlsSpace {
  readonly left: number;
  readonly right: number;
  readonly height: number;
}

export interface DragStrip {
  readonly height: number;
  readonly gaps: readonly { readonly left: number; readonly width: number }[];
}

const MAX_DRAG_GAPS = 32;
const MAX_DRAG_STRIP_HEIGHT = 80;
const WINDOW_CONTROLS_GAP = 8;

export interface FrameShortcutChord {
  readonly code: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

const HOST_SHORTCUT_COMMANDS = ["openSettings", "showShortcuts", "newAgent"] as const;
type HostShortcutCommand = (typeof HOST_SHORTCUT_COMMANDS)[number];

export type ExternalSessionsRequest =
  | { readonly op: "list"; readonly input: ExternalSessionListInput }
  | { readonly op: "read"; readonly input: ExternalSessionReadInput }
  | { readonly op: "continue"; readonly input: ExternalSessionContinueInput }
  | { readonly op: "thread"; readonly input: ExternalSessionThreadInput }
  | { readonly op: "open" | "copy" | "takeOver"; readonly input: string }
  | { readonly op: "update"; readonly input: ExternalSessionUpdateInput };

export type ExternalSessionsValue =
  | ExternalSessionList
  | ExternalSessionTranscript
  | ExternalSessionContinueResult
  | ExternalSessionThread
  | undefined;

type ExternalSessionsResult =
  | { readonly ok: true; readonly value: ExternalSessionsValue }
  | { readonly ok: false; readonly error: string };

export type HostToMarionCodeMessage =
  | ({ readonly type: "marion-code:external-sessions-result"; readonly requestId: string } & ExternalSessionsResult)
  | { readonly type: "marion-code:phone-project-hint"; readonly text: string }
  | { readonly type: "marion-code:set-theme"; readonly appearance: HostAppearance }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | { readonly type: "marion-code:open-thread"; readonly workspaceRoot: string; readonly threadId: string }
  | { readonly type: "marion-code:open-usage-prices"; readonly model: string | null }
  | { readonly type: "marion-code:pick-folder-result"; readonly requestId: string; readonly path: string | null }
  | { readonly type: "marion-code:focus" }
  | { readonly type: "marion-code:set-shown"; readonly shown: boolean }
  | { readonly type: "marion-code:set-window-controls"; readonly controls: WindowControlsSpace }
  | { readonly type: "marion-code:set-toggle-shortcut"; readonly shortcut: FrameShortcutChord }
  | {
      readonly type: "marion-code:set-host-shortcuts";
      readonly shortcuts: readonly { readonly command: HostShortcutCommand; readonly shortcut: FrameShortcutChord }[];
    };

export type MarionCodeToHostMessage =
  | {
      readonly type: "marion-code:external-sessions-request";
      readonly requestId: string;
      readonly request: ExternalSessionsRequest;
    }
  | { readonly type: "marion-code:ready" }
  | { readonly type: "marion-code:toggle-host" }
  | { readonly type: "marion-code:host-shortcut"; readonly command: HostShortcutCommand }
  | { readonly type: "marion-code:drag-gaps"; readonly strip: DragStrip }
  | { readonly type: "marion-code:open-external"; readonly url: string }
  | { readonly type: "marion-code:pick-folder"; readonly requestId: string; readonly initialPath?: string };

export interface PhoneFrameHost {
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
}

export function parseFrameOrigin(rawUrl: string | null, phoneHost: PhoneFrameHost | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (phoneHost === null)
      return parsed.protocol === "http:" && parsed.hostname === "127.0.0.1" ? parsed.origin : null;
    const sameHost = parsed.protocol === phoneHost.protocol && parsed.hostname === phoneHost.hostname;
    return sameHost && parsed.port !== phoneHost.port && parsed.port !== "" ? parsed.origin : null;
  } catch {
    return null;
  }
}

interface EmbeddedFrameUrlInput {
  readonly serverUrl: string;
  readonly appearance: HostAppearance;
  readonly hostOrigin: string;
  readonly target: MarionCodeOpenTarget | null;
  readonly phoneHost: PhoneFrameHost | null;
}

export function embeddedFrameUrl(input: EmbeddedFrameUrlInput): string | null {
  if (parseFrameOrigin(input.serverUrl, input.phoneHost) === null) return null;
  const parsed = new URL(input.serverUrl);
  parsed.searchParams.set("embedded", "marion-agent");
  if (input.phoneHost !== null) parsed.searchParams.set("hostSurface", "phone");
  parsed.searchParams.set("appearance", input.appearance);
  parsed.searchParams.set("hostOrigin", input.hostOrigin);
  const target = input.target;
  if (target && "usagePrices" in target) {
    parsed.searchParams.set("openUsagePrices", "1");
    if (target.usagePrices.model) parsed.searchParams.set("usagePriceModel", target.usagePrices.model);
  } else if (target) {
    parsed.searchParams.set("openWorkspace", target.workspaceRoot);
    if (target.threadId) parsed.searchParams.set("openThread", target.threadId);
  }
  return parsed.toString();
}

export function openTargetMessage(target: MarionCodeOpenTarget): HostToMarionCodeMessage {
  if ("usagePrices" in target) return { type: "marion-code:open-usage-prices", model: target.usagePrices.model };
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

export function windowControlsSpace(input: {
  readonly card: { readonly left: number; readonly right: number; readonly top: number };
  readonly windowWidth: number;
  readonly buttonsEnd: number;
  readonly buttonsCenter: number;
  readonly mirrored: boolean;
}): WindowControlsSpace {
  const covered = input.buttonsEnd - (input.mirrored ? input.windowWidth - input.card.right : input.card.left);
  if (input.buttonsEnd <= 0 || covered <= 0) return { left: 0, right: 0, height: 0 };
  const inset = Math.ceil(covered + WINDOW_CONTROLS_GAP);
  return {
    left: input.mirrored ? 0 : inset,
    right: input.mirrored ? inset : 0,
    height: Math.max(0, Math.round((input.buttonsCenter - input.card.top) * 2)),
  };
}

function isDistance(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function decodeDragStrip(value: unknown): DragStrip | null {
  if (!isDynamicRecord(value) || !isDistance(value.height) || value.height > MAX_DRAG_STRIP_HEIGHT) return null;
  if (!Array.isArray(value.gaps) || value.gaps.length > MAX_DRAG_GAPS) return null;
  const gaps: { left: number; width: number }[] = [];
  for (const gap of value.gaps) {
    if (!isDynamicRecord(gap) || !isDistance(gap.left) || !isDistance(gap.width)) return null;
    gaps.push({ left: gap.left, width: gap.width });
  }
  return { height: value.height, gaps };
}

function decodeExternalSessionsRequest(op: unknown, input: unknown): ExternalSessionsRequest | null {
  if (op === "list") return isExternalSessionListInput(input) ? { op, input } : null;
  if (op === "read") return isExternalSessionReadInput(input) ? { op, input } : null;
  if (op === "continue") return isExternalSessionContinueInput(input) ? { op, input } : null;
  if (op === "thread") return isExternalSessionThreadInput(input) ? { op, input } : null;
  if (op === "open" || op === "copy" || op === "takeOver")
    return typeof input === "string" && parseExternalSessionId(input) !== null ? { op, input } : null;
  if (op === "update") return isExternalSessionUpdateInput(input) ? { op, input } : null;
  return null;
}

export function decodeFrameMessage(value: unknown): MarionCodeToHostMessage | null {
  if (!isDynamicRecord(value)) return null;
  const type = typeof value.type === "string" ? value.type : undefined;
  if (type === "marion-code:ready") return { type: "marion-code:ready" };
  if (type === "marion-code:toggle-host") return { type: "marion-code:toggle-host" };
  if (type === "marion-code:host-shortcut") {
    const command = HOST_SHORTCUT_COMMANDS.find((candidate) => candidate === value.command);
    return command === undefined ? null : { type: "marion-code:host-shortcut", command };
  }
  if (type === "marion-code:drag-gaps") {
    const strip = decodeDragStrip(value.strip);
    return strip === null ? null : { type: "marion-code:drag-gaps", strip };
  }
  if (type === "marion-code:open-external") {
    return typeof value.url === "string" ? { type: "marion-code:open-external", url: value.url } : null;
  }
  if (type === "marion-code:external-sessions-request") {
    const request = decodeExternalSessionsRequest(value.op, value.input);
    if (typeof value.requestId !== "string" || value.requestId.length === 0 || request === null) return null;
    return { type, requestId: value.requestId, request };
  }
  if (type === "marion-code:pick-folder") {
    if (typeof value.requestId !== "string" || value.requestId.length === 0) return null;
    return typeof value.initialPath === "string"
      ? { type: "marion-code:pick-folder", requestId: value.requestId, initialPath: value.initialPath }
      : { type: "marion-code:pick-folder", requestId: value.requestId };
  }
  return null;
}
