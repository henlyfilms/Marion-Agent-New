import { describe, expect, it } from "vitest";
import { allowCodeFrame, buildContentSecurityPolicy } from "./content-security-policy";

describe("buildContentSecurityPolicy", () => {
  it("excludes development sockets and arbitrary loopback ports when packaged", () => {
    const connect = buildContentSecurityPolicy(true, [50123], "http://localhost:5173")
      .split("; ")
      .find((directive) => directive.startsWith("connect-src "));

    expect(connect).toBe("connect-src 'self' marion-attachment: marion-remote-attachment:");
    expect(connect).not.toContain("localhost");
    expect(connect).not.toContain("https:");
    expect(connect).not.toContain("wss:");
  });

  it.each([true, false])("allows loopback viewer frames when packaged=%s", (packaged) => {
    const directives = buildContentSecurityPolicy(packaged, [50123, 50124, 0, 65536]).split("; ");
    expect(directives.find((directive) => directive.startsWith("frame-src "))).toBe(
      "frame-src 'self' marion-attachment: marion-remote-attachment: marion-visual: marion-remote-visual: http://127.0.0.1:50123 http://127.0.0.1:50124",
    );
    expect(directives.find((directive) => directive.startsWith("script-src "))).toBe("script-src 'self'");
  });

  it("lets the renderer play an attachment recording, but only from the attachment schemes", () => {
    const policy = buildContentSecurityPolicy(true);

    expect(policy).toContain("media-src 'self' blob: marion-attachment: marion-remote-attachment:");
    expect(policy).not.toContain("media-src 'self' blob: marion-attachment: marion-remote-attachment: https:");
  });

  it("only accepts the ready origin among the assigned frame ports", () => {
    const assigned = [50123, 50124];
    const current = "http://127.0.0.1:50124";
    expect(allowCodeFrame(`${current}/?embedded=marion-agent`, assigned, current)).toBe(true);
    expect(allowCodeFrame(current, assigned, null)).toBe(false);
    expect(allowCodeFrame("http://127.0.0.1:50123", assigned, current)).toBe(false);
    expect(allowCodeFrame(current, [50123], current)).toBe(false);
    expect(allowCodeFrame("http://127.0.0.1:50124@external.invalid", assigned, current)).toBe(false);
  });

  it("keeps only the live local development origin for HMR", () => {
    const policy = buildContentSecurityPolicy(false, [], "http://localhost:5173/start?x=1");
    expect(policy).toContain("http://localhost:5173 ws://localhost:5173");
    expect(policy).not.toContain(":*");
    expect(buildContentSecurityPolicy(false, [], "https://other.example")).not.toContain("other.example");
    expect(buildContentSecurityPolicy(true, [], "http://localhost:5173")).not.toContain("localhost");
  });
});
