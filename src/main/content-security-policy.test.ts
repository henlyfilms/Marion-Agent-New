import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy } from "./content-security-policy";

describe("buildContentSecurityPolicy", () => {
  it("connects only to the app and loopback when packaged", () => {
    const connect = buildContentSecurityPolicy(true)
      .split("; ")
      .find((directive) => directive.startsWith("connect-src "));

    expect(connect).toBe("connect-src 'self' marion-attachment: marion-remote-attachment: ws://127.0.0.1:*");
    expect(connect).not.toContain("localhost");
    expect(connect).not.toContain("https:");
    expect(connect).not.toContain("wss:");
  });

  it.each([true, false])("allows loopback viewer frames when packaged=%s", (packaged) => {
    const directives = buildContentSecurityPolicy(packaged).split("; ");
    expect(directives.find((directive) => directive.startsWith("frame-src "))).toBe(
      "frame-src 'self' marion-attachment: marion-remote-attachment: marion-visual: marion-remote-visual: http://127.0.0.1:* http://localhost:*",
    );
    expect(directives.find((directive) => directive.startsWith("script-src "))).toBe("script-src 'self'");
  });

  it("lets the renderer play an attachment recording, but only from the attachment schemes", () => {
    const policy = buildContentSecurityPolicy(true);

    expect(policy).toContain("media-src 'self' blob: marion-attachment: marion-remote-attachment:");
    expect(policy).not.toContain("media-src 'self' blob: marion-attachment: marion-remote-attachment: https:");
  });

  it("keeps local development sources", () => {
    const policy = buildContentSecurityPolicy(false);

    expect(policy).toContain("http://localhost:*");
    expect(policy).toContain("ws://localhost:*");
  });
});
