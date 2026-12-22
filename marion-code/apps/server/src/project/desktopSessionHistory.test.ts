import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  RunAttemptId,
  ThreadId,
  type OrchestrationV2TurnItem,
} from "@marion-code/contracts";
import * as DateTime from "effect/DateTime";

import {
  changedHistoryItems,
  desktopHistoryItems,
  type DesktopHistoryEntry,
  overlapNotices,
  ownEntryTest,
  precedingRunOrdinal,
} from "./desktopSessionHistory.ts";

const threadId = ThreadId.make("desktop-session:codex:one");
const time = (minute: number) => `2026-12-13T10:${String(minute).padStart(2, "0")}:00.000Z`;
const attempt = RunAttemptId.make("attempt:1");
const run = (ordinal: number, from: number, to: number | null) => ({
  ordinal,
  activeAttemptId: attempt,
  startedAt: DateTime.makeUnsafe(time(from)),
  completedAt: to === null ? null : DateTime.makeUnsafe(time(to)),
});
const turn = (nativeId: string | null) => ({
  runAttemptId: attempt,
  nativeTurnRef:
    nativeId === null
      ? null
      : { driver: ProviderDriverKind.make("codex"), nativeId, strength: "strong" as const },
});
const step = (output: string | null): DesktopHistoryEntry => ({
  type: "steps",
  id: "steps:1",
  createdAt: time(1),
  steps: [
    {
      id: "1",
      kind: "command",
      title: "Run",
      detail: "ls",
      output,
      state: "done",
      added: null,
      removed: null,
    },
  ],
});
const storedOf = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
  new Map(items.map((item) => [item.id, { ...item, ordinal: 7 }]));

describe("desktopSessionHistory", () => {
  it("knows its own messages by the program that wrote them", () => {
    const isOwn = ownEntryTest({
      runs: [run(1, 10, 20)],
      providerTurns: [],
      turnOrigins: false,
    });
    assert.isTrue(isOwn({ createdAt: time(12), origin: "marion" }));
    assert.isTrue(isOwn({ createdAt: time(40), origin: "marion" }));
    assert.isFalse(isOwn({ createdAt: time(5), origin: "marion" }));
    assert.isFalse(isOwn({ createdAt: time(12), origin: "claude-desktop" }));
    assert.isTrue(isOwn({ createdAt: time(12) }));
    assert.isFalse(isOwn({ createdAt: time(30) }));
  });

  it("says when the other app got a message while a reply ran here", () => {
    const user = (minute: number): DesktopHistoryEntry => ({
      type: "user",
      id: `u${minute}`,
      text: "Hello",
      images: 0,
      createdAt: time(minute),
    });
    const notices = overlapNotices([user(5), user(12), user(30)], [run(1, 10, 20)], "Claude");
    assert.deepEqual(
      notices.map(({ id, type, createdAt }) => ({ id, type, createdAt })),
      [{ id: "u12:overlap", type: "notice", createdAt: time(12) }],
    );
    assert.deepEqual(overlapNotices([user(12)], [run(1, 10, null)], "Claude"), []);
  });

  it("knows its own ChatGPT turns by their id", () => {
    const known = ownEntryTest({
      runs: [run(1, 10, 20)],
      providerTurns: [turn("turn-a")],
      turnOrigins: true,
    });
    assert.isTrue(known({ createdAt: time(12), origin: "turn-a" }));
    assert.isFalse(known({ createdAt: time(12), origin: "turn-b" }));
    const unknown = ownEntryTest({
      runs: [run(1, 10, 20)],
      providerTurns: [turn(null)],
      turnOrigins: true,
    });
    assert.isTrue(unknown({ createdAt: time(12), origin: "turn-b" }));
    assert.isFalse(unknown({ createdAt: time(30), origin: "turn-b" }));
  });

  it("puts a message after the run that came before it", () => {
    const runs = [run(1, 10, 20), run(2, 30, 40)];
    assert.isNull(precedingRunOrdinal(time(5), runs));
    assert.equal(precedingRunOrdinal(time(25), runs), 1);
    assert.equal(precedingRunOrdinal(time(50), runs), 2);
  });

  it("writes only what changed and keeps an output that the reader cut", () => {
    const full = desktopHistoryItems(threadId, step("out"));
    assert.equal(changedHistoryItems(full, new Map()).length, 1);
    assert.equal(changedHistoryItems(full, storedOf(full)).length, 0);
    const cut = desktopHistoryItems(threadId, step(null));
    assert.equal(changedHistoryItems(cut, storedOf(full)).length, 0);
    assert.equal(changedHistoryItems(full, storedOf(cut)).length, 1);
  });
});
