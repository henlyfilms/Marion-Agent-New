import { CHAT_VISUAL_PAGE_LIMIT, isChatVisualMimeType } from "@marion/contracts/chat-visual";
import { describe, expect, it, vi } from "vitest";
import { attachmentCorsHeaders, attachmentDocumentHeaders, chatVisualResponse } from "./chat-visual-protocol";

vi.mock("electron", () => ({ app: { isPackaged: false } }));

const developmentUrl = "http://localhost:5173";

describe("visual reply pages", () => {
  it("serves the page in a sandbox with the frame script before the agent's script", async () => {
    const response = chatVisualResponse(new TextEncoder().encode("<html><head><script>agent()</script></head></html>"));
    const directives = response.headers.get("Content-Security-Policy")?.split("; ");
    expect(directives).toEqual(
      expect.arrayContaining([
        "sandbox allow-scripts allow-forms",
        "script-src 'unsafe-inline'",
        "default-src 'none'",
        "connect-src 'none'",
        "form-action 'none'",
        "img-src data: blob: marion-visual:",
      ]),
    );
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const page = await response.text();
    expect(page.indexOf("ui/notifications/size-changed")).toBeLessThan(page.indexOf("agent()"));
  });

  it("blocks network hints and keeps the static preview script-free", async () => {
    const bytes = new TextEncoder().encode('<link rel="preconnect" href="https://outside.example"><p>Local</p>');
    const page = chatVisualResponse(bytes, {}, {});
    const policy = page.headers.get("Content-Security-Policy");
    expect(policy).toContain("sandbox;");
    expect(policy).not.toContain("allow-scripts");
    expect(await page.text()).not.toContain("outside.example");
    expect(await chatVisualResponse(bytes).text()).not.toContain("outside.example");
  });

  it("does not serve a page above the limit", () => {
    expect(chatVisualResponse(new Uint8Array(CHAT_VISUAL_PAGE_LIMIT + 1)).status).toBe(404);
  });

  it("accepts only HTML", () => {
    expect(isChatVisualMimeType("text/html; charset=utf-8")).toBe(true);
    expect(isChatVisualMimeType("image/svg+xml")).toBe(false);
    expect(isChatVisualMimeType("text/plain")).toBe(false);
  });
});

describe("attachment scheme headers", () => {
  it("lets only the app read an attachment across origins", () => {
    expect(attachmentCorsHeaders(developmentUrl, developmentUrl)["Access-Control-Allow-Origin"]).toBe(developmentUrl);
    expect(attachmentCorsHeaders("marion-app://app", undefined)["Access-Control-Allow-Origin"]).toBe(
      "marion-app://app",
    );
    for (const origin of ["null", "marion-visual://file", "https://example.com", null]) {
      expect(attachmentCorsHeaders(origin, developmentUrl)).not.toHaveProperty("Access-Control-Allow-Origin");
    }
  });

  it("opens an HTML or SVG attachment in a frame with no scripts", () => {
    expect(attachmentDocumentHeaders("text/html")).toEqual({ "Content-Security-Policy": "sandbox" });
    expect(attachmentDocumentHeaders("image/svg+xml")).toEqual({ "Content-Security-Policy": "sandbox" });
    expect(attachmentDocumentHeaders("application/pdf")).toEqual({});
  });
});
