import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { databaseRow, requiredNumberColumn } from "../../backend/database/database-rows";
import { realFiles } from "../../backend/real-files";
import { type BotHome, fileMarks, ROWS_FILE, readManifest } from "./bot-package";

const { lstat, readdir } = realFiles.promises;

function newestEvent(fingerprint: string): number {
  const [, event] = JSON.parse(fingerprint);
  return typeof event === "number" ? event : 0;
}

function lostMessages(older: string, newer: string): number {
  const db = new DatabaseSync(older, { readOnly: true });
  try {
    db.prepare("ATTACH DATABASE ? AS newer").run(newer);
    const row = databaseRow(
      db
        .prepare(
          `SELECT count(*) AS total FROM (
             SELECT thread_id, message_id FROM main.projection_thread_messages WHERE author = 'user'
               AND thread_id NOT IN (
                 SELECT gone.value FROM newer.orchestration_events AS event, json_each(event.payload_json, '$.threadIds') AS gone
                 WHERE event.event_type = 'agent-thread.deleted')
             EXCEPT SELECT thread_id, message_id FROM newer.projection_thread_messages
             EXCEPT SELECT thread_id, message_id FROM newer.projection_deleted_thread_messages)`,
        )
        .get(),
    );
    return requiredNumberColumn(row ?? {}, "total");
  } finally {
    db.close();
  }
}

export async function losesWork(older: string, newer: string): Promise<boolean> {
  try {
    const [before, after] = await Promise.all([readManifest(older), readManifest(newer)]);
    if (before.hop === after.hop && newestEvent(after.fingerprint) < newestEvent(before.fingerprint)) return true;
    return lostMessages(join(older, ROWS_FILE), join(newer, ROWS_FILE)) > 0;
  } catch {
    const kept = await lstat(older).catch(() => null);
    return kept !== null && (await readdir(older)).length > 0;
  }
}

export async function contentMark(agentId: string, home: BotHome, rows: string): Promise<string> {
  const hash = createHash("sha256").update(rows);
  for (const folder of [join(home.marionRoot, "Agents", agentId), join(home.userData, "avatars", "agents", agentId)]) {
    const marks = (await fileMarks(folder)).map(({ path, mark }) => `${path}\0${mark}`).sort();
    hash.update(JSON.stringify(marks));
  }
  return hash.digest("hex");
}
