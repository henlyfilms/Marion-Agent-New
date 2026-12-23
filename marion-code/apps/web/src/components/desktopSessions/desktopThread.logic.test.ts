import { describe, expect, it } from "vite-plus/test";

import { desktopSessionOfThread } from "./desktopThread.logic";

const nativeId = "11111111-7c1e-4d0f-9a43-2f5f8e7d6c10";

describe("desktopSessionOfThread", () => {
  it("finds the session of a thread that shares it", () => {
    const claude = { id: `claude:${nativeId}`, app: "claude" };
    expect(desktopSessionOfThread(`desktop-session:claudeAgent:${nativeId}`)).toEqual(claude);
    expect(desktopSessionOfThread(`desktop-session:claudeAgent:${nativeId}:2`)).toEqual(claude);
    expect(desktopSessionOfThread(`import:codex:${nativeId}`)).toEqual({
      id: `codex:${nativeId}`,
      app: "codex",
    });
  });

  it("leaves normal threads and copies alone", () => {
    expect(desktopSessionOfThread(nativeId)).toBeNull();
    expect(desktopSessionOfThread(`desktop-app:claudeAgent:${nativeId}:abc`)).toBeNull();
    expect(desktopSessionOfThread(`desktop-session:antigravity:${nativeId}`)).toBeNull();
  });
});
