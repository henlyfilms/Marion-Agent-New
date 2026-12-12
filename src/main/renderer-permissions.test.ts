import { describe, expect, it } from "vitest";
import { canCheckRendererPermission, canRequestRendererPermission } from "./renderer-permissions";

const developmentUrl = "http://localhost:5173";

describe("renderer permissions", () => {
  it("allows sanitized clipboard writes only from the trusted renderer", () => {
    expect(canCheckRendererPermission("clipboard-sanitized-write", developmentUrl, {}, developmentUrl)).toBe(true);
    expect(
      canRequestRendererPermission(
        "clipboard-sanitized-write",
        { requestingUrl: `${developmentUrl}/settings`, isMainFrame: true },
        developmentUrl,
      ),
    ).toBe(true);
    expect(canCheckRendererPermission("clipboard-sanitized-write", "https://example.com", {}, developmentUrl)).toBe(
      false,
    );
    expect(canCheckRendererPermission("clipboard-read", developmentUrl, {}, developmentUrl)).toBe(false);
  });

  it("keeps media access limited to audio from the trusted renderer", () => {
    expect(canCheckRendererPermission("media", developmentUrl, { mediaType: "audio" }, developmentUrl)).toBe(true);
    expect(canCheckRendererPermission("media", developmentUrl, { mediaType: "video" }, developmentUrl)).toBe(false);
    expect(
      canRequestRendererPermission(
        "media",
        { requestingUrl: developmentUrl, isMainFrame: true, mediaTypes: ["audio"] },
        developmentUrl,
      ),
    ).toBe(true);
    expect(
      canRequestRendererPermission(
        "media",
        { requestingUrl: developmentUrl, isMainFrame: true, mediaTypes: ["audio", "video"] },
        developmentUrl,
      ),
    ).toBe(false);
  });

  it("allows the device location only for the trusted renderer", () => {
    expect(canCheckRendererPermission("geolocation", developmentUrl, {}, developmentUrl)).toBe(true);
    expect(
      canRequestRendererPermission("geolocation", { requestingUrl: developmentUrl, isMainFrame: true }, developmentUrl),
    ).toBe(true);
    expect(canCheckRendererPermission("geolocation", "https://example.com", {}, developmentUrl)).toBe(false);
    expect(
      canRequestRendererPermission(
        "geolocation",
        { requestingUrl: "https://example.com", isMainFrame: true },
        developmentUrl,
      ),
    ).toBe(false);
    expect(
      canRequestRendererPermission(
        "geolocation",
        { requestingUrl: "marion-visual://file/attachment-1", isMainFrame: false },
        developmentUrl,
      ),
    ).toBe(false);
  });

  it("refuses a frame inside the trusted window, such as a visual reply", () => {
    const visualFrame = { requestingUrl: "marion-visual://file/attachment-1", isMainFrame: false };
    expect(canRequestRendererPermission("clipboard-sanitized-write", visualFrame, developmentUrl)).toBe(false);
    expect(
      canRequestRendererPermission(
        "media",
        { requestingUrl: developmentUrl, isMainFrame: false, mediaTypes: ["audio"] },
        developmentUrl,
      ),
    ).toBe(false);
  });

  describe("the embedded Marion Code frame", () => {
    const marionCodeOrigin = "http://127.0.0.1:63911";
    const embedded = { topLevelUrl: `${developmentUrl}/`, marionCodeOrigin };
    const frame = (mediaTypes?: string[]) => ({
      requestingUrl: `${marionCodeOrigin}/draft/1`,
      isMainFrame: false,
      ...(mediaTypes ? { mediaTypes } : {}),
    });

    it("allows clipboard writes and the microphone for the running server inside the trusted window", () => {
      expect(canRequestRendererPermission("clipboard-sanitized-write", frame(), developmentUrl, embedded)).toBe(true);
      expect(canRequestRendererPermission("media", frame(["audio"]), developmentUrl, embedded)).toBe(true);
      expect(
        canCheckRendererPermission("clipboard-sanitized-write", marionCodeOrigin, {}, developmentUrl, embedded),
      ).toBe(true);
      expect(
        canCheckRendererPermission("media", marionCodeOrigin, { mediaType: "audio" }, developmentUrl, embedded),
      ).toBe(true);
    });

    it("refuses the camera, location, clipboard reads and other permissions", () => {
      expect(canRequestRendererPermission("media", frame(["audio", "video"]), developmentUrl, embedded)).toBe(false);
      expect(canRequestRendererPermission("geolocation", frame(), developmentUrl, embedded)).toBe(false);
      expect(canRequestRendererPermission("notifications", frame(), developmentUrl, embedded)).toBe(false);
      expect(canCheckRendererPermission("clipboard-read", marionCodeOrigin, {}, developmentUrl, embedded)).toBe(false);
      expect(
        canCheckRendererPermission("media", marionCodeOrigin, { mediaType: "video" }, developmentUrl, embedded),
      ).toBe(false);
    });

    it("refuses another local port, a stopped server and an untrusted top-level page", () => {
      const otherPort = { ...frame(), requestingUrl: "http://127.0.0.1:8080/" };
      expect(canRequestRendererPermission("clipboard-sanitized-write", otherPort, developmentUrl, embedded)).toBe(
        false,
      );
      expect(
        canRequestRendererPermission("clipboard-sanitized-write", frame(), developmentUrl, {
          ...embedded,
          marionCodeOrigin: null,
        }),
      ).toBe(false);
      expect(
        canRequestRendererPermission("clipboard-sanitized-write", frame(), developmentUrl, {
          ...embedded,
          topLevelUrl: "https://example.com/",
        }),
      ).toBe(false);
      expect(
        canRequestRendererPermission(
          "clipboard-sanitized-write",
          { ...frame(), isMainFrame: true },
          developmentUrl,
          embedded,
        ),
      ).toBe(false);
    });
  });
});
