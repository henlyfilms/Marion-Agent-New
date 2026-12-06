import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MailboxStore } from "../src/backend/mailbox-store";
import { MarionDatabase } from "../src/backend/marion-database";

const OUT = resolve(import.meta.dirname, "../.marion-build/composer-draft-restart-e2e");
const AGENT = "agent-a";
const DAY_MS = 24 * 60 * 60_000;
const root = await mkdtemp(join(tmpdir(), "marion-composer-draft-restart-"));
const profile = join(root, "profile");
const shared = join(root, "shared");
const realNow = Date.now;
const steps: string[] = [];

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlS8AAAAASUVORK5CYII=",
  "base64",
);
const zip = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...Array.from({ length: 18 }, () => 0)]);

async function open() {
  const database = new MarionDatabase(profile);
  const mailbox = new MailboxStore(profile, shared, database);
  await runCauseEffect(mailbox.initialize());
  return { database, mailbox };
}

async function bytesOf(mailbox: MailboxStore, id: string): Promise<Buffer | null> {
  const resolved = await runCauseEffect(mailbox.resolveAttachment(id));
  return resolved ? readFile(resolved.path) : null;
}

async function step(name: string, run: () => Promise<void>): Promise<void> {
  await run();
  steps.push(name);
}

try {
  let { database, mailbox } = await open();
  const zipPath = join(root, "logs.zip");
  await writeFile(zipPath, zip);
  const [pasted] = await runCauseEffect(
    mailbox.prepareImportedAttachments([], [{ name: "image.png", mimeType: "image/png", bytes: png }]),
  );
  const [picked] = await runCauseEffect(mailbox.prepareAttachments([zipPath]));
  assert.ok(pasted && picked, "The drafts were not prepared.");

  await step("a pasted image and a picked binary file survive an app restart", async () => {
    database.close();
    ({ database, mailbox } = await open());
    assert.deepEqual(await bytesOf(mailbox, pasted.id), png, "The pasted image changed or is gone.");
    assert.deepEqual(await bytesOf(mailbox, picked.id), zip, "The picked file changed or is gone.");
  });

  await step("a restored draft sends with the same attachment ids", async () => {
    const receipt = await runCauseEffect(
      mailbox.enqueue({
        sender: { kind: "user" },
        recipientAgentIds: [AGENT],
        text: "",
        draftIds: [pasted.id],
      }),
    );
    assert.equal(receipt.deliveries.length, 1, "The restored draft did not send.");
    assert.equal(await bytesOf(mailbox, pasted.id), null, "The sent draft is still a draft.");
  });

  await step("a draft left for more than seven days is removed at the next restart", async () => {
    database.close();
    Date.now = () => realNow() + 8 * DAY_MS;
    ({ database, mailbox } = await open());
    Date.now = realNow;
    assert.equal(await bytesOf(mailbox, picked.id), null, "An old draft was kept.");
  });

  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ ok: true, steps }, null, 2)}\n`);
  process.stdout.write(`composer-draft-restart-e2e: ${steps.length} steps passed\n`);
} catch (error) {
  mkdirSync(OUT, { recursive: true });
  const message = error instanceof Error ? error.message : String(error);
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ ok: false, error: message, steps }, null, 2)}\n`);
  process.stderr.write(`composer-draft-restart-e2e failed: ${message}\n`);
  process.exitCode = 1;
} finally {
  Date.now = realNow;
  await rm(root, { recursive: true, force: true });
}
