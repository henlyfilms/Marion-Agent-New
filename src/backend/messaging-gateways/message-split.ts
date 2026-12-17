import type { GatewayPlatform } from "@marion/contracts/ipc";

const FENCE = "```";

export const GATEWAY_TEXT_LIMITS: Readonly<Record<GatewayPlatform, number>> = {
  telegram: 4096,
  slack: 4000,
  discord: 2000,
  imessage: 4000,
  email: 4000,
};

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function safeEnd(text: string, start: number, end: number): number {
  if (end >= text.length) return text.length;
  if (end - start > 1 && isHighSurrogate(text.charCodeAt(end - 1))) return end - 1;
  return end;
}

function breakAt(text: string, start: number, limit: number): number {
  const hardEnd = safeEnd(text, start, start + limit);
  if (hardEnd >= text.length) return text.length;
  const window = text.slice(start, hardEnd);
  const floor = Math.floor(limit / 2);
  for (const separator of ["\n\n", "\n", ". ", " "]) {
    const at = window.lastIndexOf(separator);
    if (at >= floor) return start + at + separator.length;
  }
  return hardEnd;
}

function splitPlain(text: string, limit: number): string[] {
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    const end = breakAt(text, start, limit);
    const part = text.slice(start, end).trimEnd();
    if (part.trim()) parts.push(part);
    start = end;
    while (start < text.length && text[start] === "\n") start += 1;
  }
  return parts;
}

function fenceOpenAfter(text: string, open: boolean): boolean {
  let state = open;
  for (const line of text.split("\n")) if (line.trimStart().startsWith(FENCE)) state = !state;
  return state;
}

export function splitGatewayText(text: string, limit: number): string[] {
  const clean = text.replace(/\r\n/gu, "\n").trim();
  if (!clean) return [];
  if (clean.length <= limit) return [clean];
  const reserve = FENCE.length * 2 + 2;
  const parts = splitPlain(clean, Math.max(1, limit - reserve));
  const closed: string[] = [];
  let open = false;
  for (const part of parts) {
    const opened = open ? `${FENCE}\n${part}` : part;
    open = fenceOpenAfter(part, open);
    closed.push(open ? `${opened}\n${FENCE}` : opened);
  }
  return closed;
}
