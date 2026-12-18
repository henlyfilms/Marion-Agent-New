import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMarionLogger } from "@marion/logging";
import { macTeachObservedFrom } from "../src/backend/task-teach/teach-mac-monitor";
import { buildTeachMonitor } from "./build-teach-monitor";

const logger = createMarionLogger("teach-monitor-check");

if (process.platform !== "darwin") {
  logger.info("The Mac recording helper check runs only on macOS.");
  process.exit(0);
}

const directory = mkdtempSync(join(tmpdir(), "marion-teach-monitor-"));
try {
  const output = join(directory, "marion-teach-monitor");
  assert.equal(buildTeachMonitor(output), "built");
  const lines = execFileSync(output, ["--self-test"], { encoding: "utf8", timeout: 10_000 }).trim().split("\n");
  assert.deepEqual(lines.slice(0, 20), [
    '{"key":"Enter","type":"key"}',
    '{"secure":false,"type":"typed"}',
    '{"reason":"typing","type":"gap"}',
    '{"secure":true,"type":"typed"}',
    '{"key":"ArrowDown","type":"key"}',
    '{"secure":false,"type":"typed"}',
    '{"key":"Meta+s","type":"key"}',
    '{"secure":false,"type":"typed"}',
    '{"secure":true,"type":"typed"}',
    '{"key":"Meta+Enter","type":"key"}',
    '{"reason":"key","type":"gap"}',
    '{"secure":false,"type":"typed"}',
    '{"secure":false,"type":"typed"}',
    '{"reason":"typing","type":"gap"}',
    '{"reason":"typing","type":"gap"}',
    '{"secure":false,"type":"typed"}',
    '{"secure":false,"type":"typed"}',
    '{"key":"Alt+ArrowLeft","type":"key"}',
    '{"key":"F1","type":"key"}',
    '{"key":"Control+a","type":"key"}',
  ]);
  assert.ok(lines.slice(0, 20).every((line) => !line.includes("@") && !line.includes('"l"')));
  assert.equal(
    lines[20],
    '{"app":"Notes","frame":[10,20,30,40],"name":"New note","role":"AXButton","secure":false,"type":"click","window":"Shopping list"}',
  );
  assert.deepEqual(lines.slice(22), ["secret", "own", "shown", "own", "own", "own"]);
  const observed = lines.slice(0, 22).map((line) => macTeachObservedFrom(line));
  assert.deepEqual(observed[6], { kind: "key", surface: "mac", key: "Meta+s", inField: false, submits: null });
  assert.deepEqual(observed[20], {
    kind: "click",
    surface: "mac",
    target: { role: "AXButton", name: "New note", app: "Notes", window: "Shopping list" },
    field: false,
  });
  logger.info("The Mac recording helper compiles and its event lines read back.");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
