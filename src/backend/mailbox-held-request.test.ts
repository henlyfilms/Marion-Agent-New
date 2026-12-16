import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MailboxStore } from "./mailbox-store";
import { MarionDatabase } from "./marion-database";

const LEAD = "agent-lead";
const TEAMMATE = "agent-teammate";

let root: string;
let database: MarionDatabase;
let mailbox: MailboxStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-held-request-"));
  database = new MarionDatabase(join(root, "data"));
  mailbox = new MailboxStore(join(root, "data"), join(root, "shared"), database);
  await Effect.runPromise(mailbox.initialize());
});

afterEach(async () => {
  database.close();
  await rm(root, { recursive: true, force: true });
});

async function failureNote(teammateText?: string): Promise<string> {
  const request = await Effect.runPromise(
    mailbox.enqueue({
      sender: { kind: "agent", agentId: LEAD },
      recipientAgentIds: [TEAMMATE],
      text: "Fix the bug.",
      replyToMessageId: null,
      expectsReply: true,
    }),
  );
  await Effect.runPromise(
    mailbox.answerHeldRequest(
      TEAMMATE,
      request.messageId,
      "builder-failed",
      () => false,
      () => true,
      teammateText,
    ),
  );
  return mailbox.listQueue(LEAD).deliveries.at(-1)?.text ?? "";
}

it("gives the requester the text that the teammate wrote in the turn of a failed Builder", async () => {
  const note = await failureNote("The bug is in parser.ts, line 12.");
  expect(note).toMatch(/Builder that the teammate started for this request failed/u);
  expect(note).toContain("The bug is in parser.ts, line 12.");
});

it("adds no empty text part when the teammate wrote nothing", async () => {
  expect(await failureNote()).not.toContain("The teammate wrote");
  expect(await failureNote("  ")).not.toContain("The teammate wrote");
});
