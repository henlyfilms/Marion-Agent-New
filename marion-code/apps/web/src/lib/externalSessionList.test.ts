import { describe, expect, it, vi } from "vite-plus/test";

import { createExternalSessionList, type ExternalSessionListHost } from "./externalSessionList";
import type { ExternalSession, ExternalSessionList } from "./externalSessions";

function session(id: string, patch: Partial<ExternalSession> = {}): ExternalSession {
  return {
    id,
    app: "claude",
    origin: "desktop",
    title: id,
    folder: "/work",
    model: null,
    status: "idle",
    open: false,
    archived: false,
    parentId: null,
    continued: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

const answer = (version: string, ...sessions: ExternalSession[]): ExternalSessionList => ({
  version,
  content: { sessions, apps: ["claude"] },
});

describe("the shared list of desktop app sessions", () => {
  it("asks with the last version and keeps the same sessions when nothing changed", async () => {
    const list = vi
      .fn<ExternalSessionListHost["list"]>()
      .mockResolvedValueOnce(answer("1", session("a"), session("b")))
      .mockResolvedValueOnce({ version: "1", content: null })
      .mockResolvedValueOnce(answer("2", session("a"), session("b", { title: "New" })));
    const shared = createExternalSessionList({ list, update: async () => undefined });
    const changed = vi.fn();
    shared.subscribe(changed);
    await Promise.all([shared.refresh(), shared.refresh()]);
    expect(list.mock.calls).toEqual([[null]]);
    const first = shared.read().content;
    await shared.refresh();
    expect(list).toHaveBeenLastCalledWith("1");
    expect(shared.read().content).toBe(first);
    expect(changed).toHaveBeenCalledTimes(1);
    await shared.refresh();
    expect(shared.read().content?.sessions[0]).toBe(first?.sessions[0]);
    expect(shared.read().content?.sessions[1]?.title).toBe("New");
  });

  it("shows a change at once and ignores a list that was read before it", async () => {
    const old = Promise.withResolvers<ExternalSessionList>();
    const list = vi
      .fn<ExternalSessionListHost["list"]>()
      .mockResolvedValueOnce(answer("1", session("a"), session("b")))
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue(answer("2", session("b", { title: "Mine" })));
    const shared = createExternalSessionList({ list, update: async () => undefined });
    await shared.refresh();
    const reading = shared.refresh();
    const updates = Promise.all([
      shared.update({ id: "a", hidden: true }),
      shared.update({ id: "b", title: "Mine" }),
    ]);
    const shown = () => shared.read().content?.sessions.map(({ title }) => title);
    expect(shown()).toEqual(["Mine"]);
    old.resolve(answer("1", session("a"), session("b")));
    await updates;
    await reading;
    expect(shown()).toEqual(["Mine"]);
  });

  it("goes back to the real list when a change fails", async () => {
    const shared = createExternalSessionList({
      list: async () => answer("1", session("a")),
      update: () => Promise.reject(new Error("No space")),
    });
    await shared.refresh();
    await expect(shared.update({ id: "a", hidden: true })).rejects.toThrow("No space");
    await vi.waitFor(() => expect(shared.read().content?.sessions).toHaveLength(1));
  });
});
