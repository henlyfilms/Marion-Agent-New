import { attachmentCorsHeaders, chatVisualPolicy } from "./chat-visual-protocol";

const KEPT_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "content-disposition",
  "accept-ranges",
  "cache-control",
  "last-modified",
  "etag",
];
const PDF = "application/pdf";

export function otherComputerFile(request: Request, found: Response): Response {
  const headers = new Headers(attachmentCorsHeaders(request.headers.get("Origin")));
  for (const name of KEPT_HEADERS) {
    const value = found.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set("X-Content-Type-Options", "nosniff");
  const type = (headers.get("Content-Type") ?? "").split(";", 1)[0]?.trim().toLowerCase();
  const url = new URL(request.url);
  if (type === PDF) headers.set("Content-Type", PDF);
  else headers.set("Content-Security-Policy", url.protocol === "marion-visual:" ? chatVisualPolicy(url) : "sandbox");
  return new Response(found.body, { status: found.status, headers });
}
