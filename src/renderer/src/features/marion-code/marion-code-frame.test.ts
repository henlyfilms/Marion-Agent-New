import { describe, expect, it } from "vitest";
import {
  decodeFrameMessage,
  embeddedFrameUrl,
  isSafeExternalUrl,
  type MarionCodeOpenTarget,
  messageForReadyFrame,
  openTargetMessage,
  parseFrameOrigin,
  windowControlsSpace,
} from "./marion-code-frame";

const serverUrl = "http://127.0.0.1:63911/";
const hostOrigin = "marion-app://app";
const folderTarget: MarionCodeOpenTarget = { seq: 1, workspaceRoot: "/Users/sam/Code/site", threadId: null };
const threadTarget: MarionCodeOpenTarget = { seq: 2, workspaceRoot: "/Users/sam/Code/site", threadId: "thread-42" };
const pricesTarget: MarionCodeOpenTarget = { seq: 3, usagePrices: { model: "acme-coder-1" } };

describe("the Marion Code frame origin", () => {
  it("accepts only an http address on 127.0.0.1", () => {
    expect(parseFrameOrigin(serverUrl, null)).toBe("http://127.0.0.1:63911");
    expect(parseFrameOrigin("http://127.0.0.1:63911/draft/1?x=1", null)).toBe("http://127.0.0.1:63911");
  });

  it("refuses every other address", () => {
    expect(parseFrameOrigin(null, null)).toBeNull();
    expect(parseFrameOrigin("", null)).toBeNull();
    expect(parseFrameOrigin("not a url", null)).toBeNull();
    expect(parseFrameOrigin("https://127.0.0.1:63911/", null)).toBeNull();
    expect(parseFrameOrigin("http://localhost:63911/", null)).toBeNull();
    expect(parseFrameOrigin("http://127.0.0.1.example.com/", null)).toBeNull();
    expect(parseFrameOrigin("http://example.com@evil.test/", null)).toBeNull();
    expect(parseFrameOrigin("https://example.com/", null)).toBeNull();
    expect(parseFrameOrigin("file:///etc/hosts", null)).toBeNull();
  });
});

describe("the Marion Code frame origin on a paired phone", () => {
  const phoneHost = { protocol: "https:", hostname: "mac.example.ts.net", port: "10443" };

  it("accepts only the Marion Code port on the same Tailscale name", () => {
    expect(parseFrameOrigin("https://mac.example.ts.net:10445/", phoneHost)).toBe("https://mac.example.ts.net:10445");
  });

  it("refuses the phone app itself, other hosts and the loopback server", () => {
    expect(parseFrameOrigin("https://mac.example.ts.net:10443/", phoneHost)).toBeNull();
    expect(parseFrameOrigin("https://mac.example.ts.net/", phoneHost)).toBeNull();
    expect(parseFrameOrigin("http://mac.example.ts.net:10445/", phoneHost)).toBeNull();
    expect(parseFrameOrigin("https://evil.example.ts.net:10445/", phoneHost)).toBeNull();
    expect(parseFrameOrigin("https://mac.example.ts.net.evil.test:10445/", phoneHost)).toBeNull();
    expect(parseFrameOrigin("http://127.0.0.1:63911/", phoneHost)).toBeNull();
  });

  it("marks the frame address as the phone surface", () => {
    const url = embeddedFrameUrl({
      serverUrl: "https://mac.example.ts.net:10445/",
      appearance: "dark",
      hostOrigin: "https://mac.example.ts.net:10443",
      target: null,
      phoneHost,
    });
    expect(new URL(url ?? "").searchParams.get("hostSurface")).toBe("phone");
  });
});

describe("the Marion Code frame address", () => {
  it("names the host origin and the embed mode", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "dark", hostOrigin, target: null, phoneHost: null });
    const params = new URL(url ?? "").searchParams;
    expect(new URL(url ?? "").origin).toBe("http://127.0.0.1:63911");
    expect(params.get("embedded")).toBe("marion-agent");
    expect(params.get("appearance")).toBe("dark");
    expect(params.get("hostOrigin")).toBe(hostOrigin);
    expect(params.has("openWorkspace")).toBe(false);
    expect(params.has("openThread")).toBe(false);
  });

  it("carries the folder alone when the request has no thread", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "light", hostOrigin, target: folderTarget, phoneHost: null });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openWorkspace")).toBe("/Users/sam/Code/site");
    expect(params.has("openThread")).toBe(false);
  });

  it("carries the folder and the thread when the request has a thread", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "soft", hostOrigin, target: threadTarget, phoneHost: null });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openWorkspace")).toBe("/Users/sam/Code/site");
    expect(params.get("openThread")).toBe("thread-42");
  });

  it("carries the price editor and its model when the request opens model prices", () => {
    const url = embeddedFrameUrl({ serverUrl, appearance: "dark", hostOrigin, target: pricesTarget, phoneHost: null });
    const params = new URL(url ?? "").searchParams;
    expect(params.get("openUsagePrices")).toBe("1");
    expect(params.get("usagePriceModel")).toBe("acme-coder-1");
    expect(params.has("openWorkspace")).toBe(false);
  });

  it("builds no address for a server that is not on the loopback interface", () => {
    expect(
      embeddedFrameUrl({
        serverUrl: "https://example.com/",
        appearance: "dark",
        hostOrigin,
        target: threadTarget,
        phoneHost: null,
      }),
    ).toBeNull();
    expect(
      embeddedFrameUrl({
        serverUrl: "http://localhost:63911/",
        appearance: "dark",
        hostOrigin,
        target: null,
        phoneHost: null,
      }),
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

  it("reads the requests for sessions of other apps", () => {
    const request = (op: unknown, input?: unknown, requestId: unknown = "r1") =>
      decodeFrameMessage({ type: "marion-code:external-sessions-request", requestId, op, input });
    const id = "claude:00000000-0000-4000-8000-000000000001";
    const messageId = "00000000-0000-4000-8000-000000000002";
    expect(request("list", { version: null })).toMatchObject({ requestId: "r1", request: { op: "list" } });
    expect(request("read", { id, limit: 50, version: null })).toMatchObject({
      request: { op: "read", input: { id, limit: 50, version: null } },
    });
    expect(request("continue", { id, messageId, text: "Go" })).toMatchObject({ request: { op: "continue" } });
    expect(request("open", id)).toMatchObject({ request: { op: "open", input: id } });
    expect(request("update", { id, title: "New name", hidden: false })).toMatchObject({ request: { op: "update" } });
    expect(request("update", { id: "claude:agent-a000000000000001", hidden: true })).not.toBeNull();
    expect(request("list", { version: null }, "")).toBeNull();
    expect(request("list")).toBeNull();
    expect(request("update", { id })).toBeNull();
    expect(request("update", { id, title: " " })).toBeNull();
    expect(request("update", { id: "../../etc", hidden: true })).toBeNull();
    expect(request("thread", { id, follow: true })).toMatchObject({
      request: { op: "thread", input: { id, follow: true } },
    });
    expect(request("thread", { id })).toBeNull();
    expect(request("copy", id)).toMatchObject({ request: { op: "copy", input: id } });
    expect(request("takeOver", id)).toMatchObject({ request: { op: "takeOver", input: id } });
    expect(request("takeOver", "claude:../../etc")).toBeNull();
    expect(request("read", { id: "../../etc", limit: 50, version: null })).toBeNull();
    expect(request("continue", { id, messageId, text: " " })).toBeNull();
    expect(request("open", "https://example.com")).toBeNull();
    expect(request("remove", id)).toBeNull();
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
