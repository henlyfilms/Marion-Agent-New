import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { OUT, ProofFailed, type Room, RoomContext } from "./harness";
import { room1 } from "./room-1-roles-marion-code";
import { room2 } from "./room-2-quota-teammate";
import { room3 } from "./room-3-compaction-learning";
import { room4 } from "./room-4-access-signing";
import { room5 } from "./room-5-phone-images";
import { room6 } from "./room-6-grokbot-hermes-v3";

const logger = createMarionLogger("test-room");
const ROOMS: readonly Room[] = [room1, room2, room3, room4, room5, room6];

interface Result {
  room: number;
  id: string;
  text: string;
  status: "PASS" | "FAIL";
  evidence: string;
  durationMs: number;
}

function chosenRooms(): Room[] {
  const asked = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
  if (asked.length === 0) return [...ROOMS];
  for (const value of asked)
    if (!ROOMS.some((room) => String(room.number) === value))
      throw new Error(`There is no Test Room ${value}. Give a number from 1 to ${ROOMS.length}.`);
  return ROOMS.filter((room) => asked.includes(String(room.number)));
}

const rooms = chosenRooms();
const context = new RoomContext();
const results: Result[] = [];
const startedAt = new Date();

try {
  for (const room of rooms) {
    process.stdout.write(`\nTest Room ${room.number}: ${room.title}\n`);
    for (const requirement of room.requirements) {
      const started = Date.now();
      let status: Result["status"] = "FAIL";
      let evidence: string;
      try {
        evidence = await requirement.prove(context);
        status = "PASS";
      } catch (error) {
        evidence = error instanceof Error ? error.message : String(error);
        const picture = await context.captureApp(`failed-${requirement.id}`);
        if (picture) evidence += `\nWindow: ${picture}`;
        if (!(error instanceof ProofFailed))
          logger.error("A Test Room proof stopped with an error.", { id: requirement.id, cause: toLogValue(error) });
      }
      results.push({
        room: room.number,
        id: requirement.id,
        text: requirement.text,
        status,
        evidence,
        durationMs: Date.now() - started,
      });
      process.stdout.write(`${status} ${requirement.id} ${requirement.text}\n     ${evidence}\n`);
    }
  }
} finally {
  const problems = await context.dispose();
  for (const problem of problems) logger.error(problem);
  const failed = results.filter((result) => result.status === "FAIL");
  const expected = rooms.reduce((total, room) => total + room.requirements.length, 0);
  const passed = failed.length === 0 && results.length === expected && problems.length === 0;
  mkdirSync(OUT, { recursive: true });
  const name =
    rooms.length === ROOMS.length ? "report.json" : `report-room-${rooms.map((room) => room.number).join("-")}.json`;
  writeFileSync(
    join(OUT, name),
    `${JSON.stringify({ passed, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), rooms: rooms.map((room) => room.number), results, problems }, null, 2)}\n`,
  );
  process.stdout.write(
    `\n${passed ? "PASS" : "FAIL"} ${results.length - failed.length}/${expected} requirements. Report: ${join(OUT, name)}\n`,
  );
  if (!passed) process.exitCode = 1;
}
