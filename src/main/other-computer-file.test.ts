// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { otherComputerFile } from "./other-computer-file";

vi.mock("electron", () => ({ app: { isPackaged: true } }));

function shown(url: string, headers: Record<string, string>): Headers {
  return otherComputerFile(new Request(url), new Response("content", { headers })).headers;
}

describe("a file that another computer sends", () => {
  it("never decides about its own rights", () => {
    const headers = shown("marion-attachment://file/one", {
      "Content-Type": "text/html",
      "Content-Security-Policy": "script-src *",
      "Access-Control-Allow-Origin": "*",
      "Set-Cookie": "a=b",
      Refresh: "0;url=https://example.com",
    });
    expect(headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    for (const name of ["Access-Control-Allow-Origin", "Set-Cookie", "Refresh"]) expect(headers.get(name)).toBeNull();
  });

  it("keeps the rules of a chat visual, also without a policy from there", () => {
    const interactive = shown("marion-visual://file/one", { "Content-Type": "text/html" });
    expect(interactive.get("Content-Security-Policy")).toContain("connect-src 'none'");
    expect(interactive.get("Content-Security-Policy")).toContain("script-src 'unsafe-inline'");
    const fixed = shown("marion-visual://file/one?static=1", { "Content-Type": "text/html" });
    expect(fixed.get("Content-Security-Policy")).toContain("connect-src 'none'");
  });

  it("lets a PDF show, and only as a PDF", () => {
    const headers = shown("marion-attachment://file/one", { "Content-Type": "Application/PDF; x=1" });
    expect(headers.get("Content-Type")).toBe("application/pdf");
    expect(headers.get("Content-Security-Policy")).toBeNull();
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
  });
});
