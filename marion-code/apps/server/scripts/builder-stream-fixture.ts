import { OrchestrationV2ThreadStreamItem } from "@marion-code/contracts";
import { Effect, Schema, Stream } from "effect";
import { withLiveTextDeltas } from "../src/orchestration-v2/ThreadStream.ts";

const codec = Schema.toCodecJson(OrchestrationV2ThreadStreamItem);
const decode = Schema.decodeUnknownSync(codec);
const encode = Schema.encodeSync(codec);
const now = "2026-12-16T12:00:00.000Z";
const threadId = "thread:one";
const runId = "run:1";
const messageId = "reply";
const common = { threadId, runId, nodeId: "node", updatedAt: now };
const chunks = [
  "This ",
  "This reply 🔵",
  "This reply 🔵 is complete.",
  "This reply 🔵 is complete.",
];
const events = chunks.flatMap((text, index) => {
  const streaming = index < chunks.length - 1;
  function event(sequence: number, type: string, payload: object) {
    return decode({
      kind: "event",
      sequence,
      event: { id: "event-" + sequence, threadId, runId, occurredAt: now, type, payload },
    });
  }
  return [
    event(2 * index + 1, "message.updated", {
      ...common,
      id: messageId,
      text,
      role: "assistant",
      attachments: [],
      streaming,
      createdBy: "agent",
      creationSource: "provider",
      createdAt: now,
    }),
    event(2 * index + 2, "turn-item.updated", {
      ...common,
      id: "item",
      messageId,
      text,
      streaming,
      type: "assistant_message",
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      title: null,
      startedAt: now,
      completedAt: streaming ? null : now,
      status: streaming ? "running" : "completed",
    }),
  ];
});
const frames = await Effect.runPromise(
  Stream.fromIterable(events).pipe(
    Stream.rechunk(process.argv[2] === "separate" ? 1 : events.length),
    withLiveTextDeltas,
    Stream.runCollect,
  ),
);
process.stdout.write(JSON.stringify(frames.map((frame) => encode(frame))));
