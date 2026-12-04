import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { decodeQueue } from "../preload/conversation-decoding";
import { MailboxStore } from "./mailbox-store";
import { MarionDatabase } from "./marion-database";

const AGENT = "agent-6f1c1a52-7d3e-4bb8-9a51-2f3c8f0b4d11";
const opened: MarionDatabase[] = [];
const roots: string[] = [];

async function openMailbox() {
  const userData = await mkdtemp(join(tmpdir(), "marion-attachment-count-"));
  roots.push(userData);
  const database = new MarionDatabase(userData);
  opened.push(database);
  const mailbox = new MailboxStore(userData, join(userData, "shared"), database);
  await Effect.runPromise(mailbox.initialize());
  return mailbox;
}

function files(count: number, prefix: string) {
  return Array.from({ length: count }, (_, index) => ({
    name: `${prefix}-${index}.txt`,
    mimeType: "text/plain",
    bytes: new TextEncoder().encode(`${prefix} ${index}`),
  }));
}

afterEach(async () => {
  for (const database of opened.splice(0)) database.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe("mailbox attachments have no count cap", () => {
  it.each([15, 60])("stores %i dropped files and queues them on one message", async (count) => {
    const mailbox = await openMailbox();
    const drafts = await Effect.runPromise(mailbox.prepareImportedAttachments([], files(count, "drop")));
    expect(drafts).toHaveLength(count);

    const receipt = await Effect.runPromise(
      mailbox.enqueue({
        sender: { kind: "user" },
        recipientAgentIds: [AGENT],
        text: "All the files",
        draftIds: drafts.map((draft) => draft.id),
        sourcePaths: [],
        replyToMessageId: null,
      }),
    );
    expect(receipt.deliveries).toHaveLength(1);

    const queue = decodeQueue(mailbox.listQueue(AGENT));
    expect(queue.deliveries[0]?.attachments.map((attachment) => attachment.name)).toEqual(
      drafts.map((draft) => draft.name),
    );
  });

  it("keeps more than 50 unsent draft files at once", async () => {
    const mailbox = await openMailbox();
    const first = await Effect.runPromise(mailbox.prepareImportedAttachments([], files(40, "first")));
    const second = await Effect.runPromise(mailbox.prepareImportedAttachments([], files(40, "second")));
    expect(first.length + second.length).toBe(80);
    expect(new Set([...first, ...second].map((draft) => draft.id)).size).toBe(80);
  });
});
