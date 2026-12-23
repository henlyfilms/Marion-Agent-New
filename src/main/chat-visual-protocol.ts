import {
  CHAT_VISUAL_FRAME_SANDBOX,
  CHAT_VISUAL_NO_DNS_PREFETCH,
  CHAT_VISUAL_PAGE_LIMIT,
  CHAT_VISUAL_STATIC_APPEARANCE_PARAMETER,
  CHAT_VISUAL_STATIC_PARAMETER,
  type ChatVisualDocumentOptions,
  chatVisualAppTheme,
  chatVisualDocument,
  withoutResourceHints,
} from "@marion/contracts/chat-visual";
import { developmentRendererUrl, isTrustedRendererUrl } from "./trusted-renderer";

const DOCUMENT_MIME_TYPES = new Set(["text/html", "application/xhtml+xml", "image/svg+xml"]);

function baseMimeType(mimeType: string): string {
  return (mimeType.split(";", 1)[0] ?? "").trim().toLowerCase();
}

const VISUAL_RESTRICTIONS = [
  "connect-src 'none'",
  "default-src 'none'",
  "style-src 'unsafe-inline' marion-visual:",
  "img-src data: blob: marion-visual:",
  "font-src data: marion-visual:",
  "media-src data: blob: marion-visual:",
  "form-action 'none'",
].join("; ");

const STATIC_PAGE_POLICY = `sandbox; ${VISUAL_RESTRICTIONS}`;
const INTERACTIVE_PAGE_POLICY = `sandbox ${CHAT_VISUAL_FRAME_SANDBOX}; script-src 'unsafe-inline'; ${VISUAL_RESTRICTIONS}`;

export function staticChatVisualOptions(url: URL): ChatVisualDocumentOptions | null {
  if (url.searchParams.get(CHAT_VISUAL_STATIC_PARAMETER) !== "1") return null;
  const appearance = url.searchParams.get(CHAT_VISUAL_STATIC_APPEARANCE_PARAMETER);
  return appearance === "light" || appearance === "dark" ? { theme: chatVisualAppTheme(appearance), appearance } : {};
}

export function chatVisualPolicy(url: URL): string {
  return staticChatVisualOptions(url) === null ? INTERACTIVE_PAGE_POLICY : STATIC_PAGE_POLICY;
}

export function chatVisualResponse(
  bytes: Uint8Array,
  options: ChatVisualDocumentOptions = {},
  staticOptions: ChatVisualDocumentOptions | null = null,
): Response {
  if (bytes.byteLength > CHAT_VISUAL_PAGE_LIMIT) return new Response("Not found", { status: 404 });
  const staticPage = staticOptions !== null;
  const html = withoutResourceHints(new TextDecoder().decode(bytes));
  const document = chatVisualDocument(html, {
    ...options,
    ...staticOptions,
    head: `${CHAT_VISUAL_NO_DNS_PREFETCH}${options.head ?? ""}`,
    ...(staticPage ? { bootstrap: false } : {}),
  });
  return new Response(document, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": staticPage ? STATIC_PAGE_POLICY : INTERACTIVE_PAGE_POLICY,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function attachmentCorsHeaders(
  origin: string | null,
  developmentUrl = developmentRendererUrl(),
): Record<string, string> {
  if (origin && isTrustedRendererUrl(origin, developmentUrl)) {
    return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
  }
  return { Vary: "Origin" };
}

export function attachmentDocumentHeaders(mimeType: string): Record<string, string> {
  return DOCUMENT_MIME_TYPES.has(baseMimeType(mimeType)) ? { "Content-Security-Policy": "sandbox" } : {};
}
