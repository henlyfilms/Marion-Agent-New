import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { isNewerMobileVersion } from "../packages/contracts/src/mobile-features";
import { isNewerRelease } from "../packages/contracts/src/release-version";
import { isNewerRelease as isNewerMacHostRelease } from "./host-manager-macos";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPORT = join(root, ".openbot-build", "release-version-comparator-e2e.json");
const STABLE = /^\d+\.\d+\.\d+$/u;

const casesSchema = z.object({
  cases: z.array(
    z.object({
      candidate: z.string(),
      current: z.string(),
      newer: z.boolean(),
      bash: z.boolean().optional(),
      note: z.string().optional(),
    }),
  ),
});
const { cases } = casesSchema.parse(
  JSON.parse(readFileSync(join(root, "scripts", "release-version-cases.json"), "utf8")),
);

interface Result {
  comparator: string;
  candidate: string;
  current: string;
  expected: boolean;
  actual: boolean | string;
  passed: boolean;
}
const results: Result[] = [];
function record(comparator: string, candidate: string, current: string, expected: boolean, actual: boolean | string) {
  results.push({ comparator, candidate, current, expected, actual, passed: actual === expected });
}

for (const { candidate, current, newer } of cases) {
  record("contracts isNewerRelease", candidate, current, newer, isNewerRelease(candidate, current));
  if (STABLE.test(candidate) && STABLE.test(current) && !/(^|\.)0\d/u.test(`${candidate}.${current}`))
    record("mobile isNewerMobileVersion", candidate, current, newer, isNewerMobileVersion(candidate, current));
  if (STABLE.test(candidate) && STABLE.test(current))
    record("macOS host isNewerRelease", candidate, current, newer, isNewerMacHostRelease(candidate, current));
}

mkdirSync(dirname(REPORT), { recursive: true });
const passed = results.every((entry) => entry.passed);
writeFileSync(REPORT, `${JSON.stringify({ passed, results }, null, 2)}\n`);
const comparators = [...new Set(results.map((entry) => entry.comparator))];
for (const comparator of comparators) {
  const own = results.filter((entry) => entry.comparator === comparator);
  const failed = own.filter((entry) => !entry.passed);
  process.stdout.write(`${failed.length === 0 ? "pass" : "FAIL"}  ${comparator} (${own.length} pairs)\n`);
  for (const entry of failed)
    process.stdout.write(
      `      ${JSON.stringify(entry.candidate)} vs ${JSON.stringify(entry.current)}: expected ${entry.expected}, got ${entry.actual}\n`,
    );
}
process.stdout.write(`\nReport: ${REPORT}\n`);
process.exit(passed ? 0 : 1);
