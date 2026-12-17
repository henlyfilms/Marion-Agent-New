import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  broadcastToRenderers,
  type RendererIpcWindow,
  sendToDesktopRenderer,
  sendToRenderer,
  setRendererMirror,
} from "./renderer-ipc";

function fakeWindow(): RendererIpcWindow & { sent: unknown[][] } {
  const sent: unknown[][] = [];
  return {
    sent,
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      mainFrame: { isDestroyed: () => false, detached: false },
      send: (channel: string, ...args: unknown[]) => {
        sent.push([channel, ...args]);
      },
    },
  };
}

const status = { state: "stopped" as const, url: null, error: null };

describe("renderer IPC", () => {
  afterEach(() => setRendererMirror(null));

  it("mirrors ordinary events to the phone", () => {
    const mirror = vi.fn();
    setRendererMirror(mirror);
    const window = fakeWindow();
    expect(sendToRenderer(window, IPC_ENDPOINTS.marionCode.changed, status)).toBe(true);
    expect(mirror).toHaveBeenCalledTimes(1);
    expect(window.sent).toEqual([[IPC_ENDPOINTS.marionCode.changed.channel, status]]);
  });

  it("keeps desktop-only events off the phone", () => {
    const mirror = vi.fn();
    setRendererMirror(mirror);
    const window = fakeWindow();
    expect(sendToDesktopRenderer(window, IPC_ENDPOINTS.marionCode.changed, status)).toBe(true);
    expect(mirror).not.toHaveBeenCalled();
    expect(window.sent).toEqual([[IPC_ENDPOINTS.marionCode.changed.channel, status]]);
  });

  it("sends a broadcast to the phone once, with no window or with many", () => {
    const mirror = vi.fn();
    setRendererMirror(mirror);
    broadcastToRenderers([], IPC_ENDPOINTS.marionCode.changed, status);
    expect(mirror).toHaveBeenCalledExactlyOnceWith(null, IPC_ENDPOINTS.marionCode.changed.channel, [status]);
    mirror.mockClear();
    const windows = [fakeWindow(), fakeWindow()];
    broadcastToRenderers(windows, IPC_ENDPOINTS.marionCode.changed, status);
    expect(mirror).toHaveBeenCalledOnce();
    for (const window of windows) expect(window.sent).toEqual([[IPC_ENDPOINTS.marionCode.changed.channel, status]]);
  });
});
