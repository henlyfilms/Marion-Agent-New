import { describe, expect, it } from "vitest";
import {
  decodeFrameMessage,
  embeddedFrameUrl,
  isSafeExternalUrl,
  type MarionCodeOpenTarget,
  messageForReadyFrame,
  openTargetMessage,
  parseLoopbackOrigin,
  windowControlsSpace,
} from "./marion-code-frame";

const serverUrl = "http://127.0.0.1:63911/";
const hostOrigin = "marion-app://app";
const folderTarget: MarionCodeOpenTarget = { seq: 1, workspaceRoot: "/Users/sam/Code/site", threadId: null };
const threadTarget: MarionCodeOpenTarget = { seq: 2, workspaceRoot: "/Users/sam/Code/site", threadId: "thread-42" };
const pricesTarget: MarionCodeOpenTarget = { seq: 3, usagePrices: { model: "acme-coder-1" } };

describe("the Marion Code frame origin", () => {
  it("accepts only an http address on 127.0.0.1", () => {
    expect(parseLoopbackOrigin(serverUrl)).toBe("http://127.0.0.1:63911");
    expect(parseLoopbackOrigin("http://127.0.0.1:63911/draft/1?x=1")).toBe("http://127.0.0.1:63911");
  });

  it("refuses every other address", () => {
    expect(parseLoopbackOrigin(null)).toBeNull();
    expect(parseLoopbackOrigin("")).toBeNull();
    expect(parseLoopbackOrigin("not a url")).toBeNull();
    expect(parseLoopbackOrigin("https://127.0.0.1:63911/")).toBeNull();
    expect(parseLoopbackOrigin("http://localhost:63911/")).toBeNull();
    expect(parseLoopbackOrigin("http://127.0.0.1.example.com/")).toBeNull();
    expect(parseLoopbackOrigin("http://example.com@evil.test/")).toBeNull();
    expect(parseLoopbackOrigin("https://example.com/")).toBeNull();
    expect(parseLoopbackOrigin("file:///etc/hosts")).toBeNull();
  });
});

describe("the Marion Code frame address", () => {
  it("names the host origin and the embed mode", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "dark", hostOrigin, target: null });
    const params = new URL(url ?? "").searchParams;
    expect(new URL(url ?? "").origin).toBe("http://127.0.0.1:63911");
    expect(params.get("embedded")).toBe("marion-agent");
    expect(params.get("appearance")).toBe("dark");
    expect(params.get("hostOrigin")).toBe(hostOrigin);
    expect(params.has("openWorkspace")).toBe(false);
    expect(params.has("openThread")).toBe(false);
  });

  it("carries the folder alone when the request has no thread", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "light", hostOrigin, target: folderTarget });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openWorkspace")).toBe("/Users/sam/Code/site");
    expect(params.has("openThread")).toBe(false);
  });

  it("carries the folder and the thread when the request has a thread", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "soft", hostOrigin, target: threadTarget });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openWorkspace")).toBe("/Users/sam/Code/site");
    expect(params.get("openThread")).toBe("thread-42");
  });

  it("carries the price editor and its model when the request opens model prices", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "dark", hostOrigin, target: pricesTarget });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openUsagePrices")).toBe("1");
    expect(params.get("usagePriceModel")).toBe("acme-coder-1");
    expect(params.has("openWorkspace")).toBe(false);
  });

  it("builds no address for a server that is not on the loopback interface", () => {
    expect(
      embeddedFrameUrl({ serverUrl: "https://example.com/", appearance: "dark", hostOrigin, target: threadTarget }),
    ).toBeNull();
    expect(
      embeddedFrameUrl({ serverUrl: "http://localhost:63911/", appearance: "dark", hostOrigin, target: null }),
    ).toBeNull();
  });
});

describe("the open request for the Marion Code frame", () => {
  it("opens the exact thread when the request has a thread", () => {
    expect(openTargetMessage(threadTarget)).toEqual({
      type: "marion-code:open-thread",
      workspaceRoot: "/Users/sam/Code/site",
      threadId: "thread-42",
    });
  });

  it("opens the folder when the request has no thread", () => {
    expect(openTargetMessage(folderTarget)).toEqual({
      type: "marion-code:open-workspace",
      workspaceRoot: "/Users/sam/Code/site",
    });
  });

  it("opens the price editor at the model when the request opens model prices", () => {
    expect(openTargetMessage(pricesTarget)).toEqual({ type: "marion-code:open-usage-prices", model: "acme-coder-1" });
    expect(openTargetMessage({ seq: 4, usagePrices: { model: null } })).toEqual({
      type: "marion-code:open-usage-prices",
      model: null,
    });
  });

  it("sends no message for the request that the frame address already carried", () => {
    expect(messageForReadyFrame(threadTarget, threadTarget.seq)).toBeNull();
  });

  it("sends a message for a request that the frame address did not carry", () => {
    expect(messageForReadyFrame(threadTarget, null)).toEqual(openTargetMessage(threadTarget));
    expect(messageForReadyFrame(threadTarget, folderTarget.seq)).toEqual(openTargetMessage(threadTarget));
  });
});

describe("messages from the Marion Code frame", () => {
  it("decodes the known messages", () => {
    expect(decodeFrameMessage({ type: "marion-code:ready" })).toEqual({ type: "marion-code:ready" });
    expect(decodeFrameMessage({ type: "marion-code:toggle-host", extra: 1 })).toEqual({
      type: "marion-code:toggle-host",
    });
    expect(decodeFrameMessage({ type: "marion-code:open-external", url: "https://example.com/" })).toEqual({
      type: "marion-code:open-external",
      url: "https://example.com/",
    });
    expect(decodeFrameMessage({ type: "marion-code:pick-folder", requestId: "r1" })).toEqual({
      type: "marion-code:pick-folder",
      requestId: "r1",
    });
    expect(decodeFrameMessage({ type: "marion-code:pick-folder", requestId: "r1", initialPath: "/Users/sam" })).toEqual(
      { type: "marion-code:pick-folder", requestId: "r1", initialPath: "/Users/sam" },
    );
  });

  it("refuses malformed and unknown messages", () => {
    expect(decodeFrameMessage(null)).toBeNull();
    expect(decodeFrameMessage("marion-code:ready")).toBeNull();
    expect(decodeFrameMessage([])).toBeNull();
    expect(decodeFrameMessage({})).toBeNull();
    expect(decodeFrameMessage({ type: 7 })).toBeNull();
    expect(decodeFrameMessage({ type: "marion-code:open-thread", workspaceRoot: "/", threadId: "t" })).toBeNull();
    expect(decodeFrameMessage({ type: "marion-code:open-external" })).toBeNull();
    expect(decodeFrameMessage({ type: "marion-code:open-external", url: 5 })).toBeNull();
    expect(decodeFrameMessage({ type: "marion-code:pick-folder" })).toBeNull();
    expect(decodeFrameMessage({ type: "marion-code:pick-folder", requestId: "" })).toBeNull();
  });

  it("opens only web links outside the app", () => {
    expect(isSafeExternalUrl("https://example.com/docs")).toBe(true);
    expect(isSafeExternalUrl("http://example.com/")).toBe(true);
    expect(isSafeExternalUrl("file:///etc/hosts")).toBe(false);
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("marion-app://app/settings")).toBe(false);
    expect(isSafeExternalUrl("not a url")).toBe(false);
  });
});

describe("the title strip of Marion Code", () => {
  const lights = { windowWidth: 1200, buttonsEnd: 73, buttonsCenter: 23, mirrored: false };

  it("keeps the window buttons clear in Simple mode and beside the rail", () => {
    const simple = windowControlsSpace({ ...lights, card: { left: 5, right: 1195, top: 5 } });
    expect(simple).toEqual({ left: 76, right: 0, height: 36 });
    const rail = windowControlsSpace({ ...lights, card: { left: 53, right: 1195, top: 5 } });
    expect(rail).toEqual({ left: 28, right: 0, height: 36 });
  });

  it("follows the buttons to the right side", () => {
    const mirrored = { ...lights, mirrored: true, card: { left: 5, right: 1195, top: 5 } };
    expect(windowControlsSpace(mirrored)).toEqual({ left: 0, right: 76, height: 36 });
  });

  it("needs no space where the window has no buttons over the card", () => {
    const none = { left: 0, right: 0, height: 0 };
    expect(windowControlsSpace({ ...lights, buttonsEnd: 0, card: { left: 5, right: 1195, top: 5 } })).toEqual(none);
    expect(windowControlsSpace({ ...lights, card: { left: 90, right: 1195, top: 5 } })).toEqual(none);
  });

  it("decodes the places that move the window and refuses broken ones", () => {
    const strip = { height: 36, gaps: [{ left: 383, width: 692 }] };
    const decode = (value: unknown) => decodeFrameMessage({ type: "marion-code:drag-gaps", strip: value });
    expect(decode(strip)).toEqual({ type: "marion-code:drag-gaps", strip });
    expect(decode(null)).toBeNull();
    expect(decode({ height: 820, gaps: [] })).toBeNull();
    expect(decode({ height: 36, gaps: "all" })).toBeNull();
    expect(decode({ height: 36, gaps: [{ left: -4, width: 10 }] })).toBeNull();
    expect(decode({ height: 36, gaps: [{ left: 0, width: Number.POSITIVE_INFINITY }] })).toBeNull();
    expect(decode({ height: 36, gaps: Array.from({ length: 33 }, () => ({ left: 0, width: 30 })) })).toBeNull();
  });
});
