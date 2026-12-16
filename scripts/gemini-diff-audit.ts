import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createMarionLogger } from "@marion/logging";

const logger = createMarionLogger("gemini-diff-audit");

const AUDIT_FOLDER = join(".marion-build", "audits");
const DEFAULT_MODEL = "gemini-4-neon-high";
const DEFAULT_MIN_REMAINING_PERCENT = 10;
const AUDIT_TIMEOUT_MS = 45 * 60_000;
const USAGE_TIMEOUT_MS = 60_000;
const RESERVE_CHECK_TIMEOUT_MS = 10_000;
const RESERVE_PAUSED_EXIT = 75;
const MARION_AGY = resolve(import.meta.dirname, "..", "resources", "cli", "marion-agy");
const DIFF_BUFFER_BYTES = 256 * 1024 * 1024;
const READ_ONLY_COMMANDS = ["git log", "git show", "git diff", "git grep", "git blame", "grep", "ls", "wc", "head"];
const READ_ONLY_SETTINGS = JSON.stringify({
  permissions: { allow: READ_ONLY_COMMANDS.map((command) => `command(${command})`) },
});

interface AuditOptions {
  readonly base: string;
  readonly head: string;
  readonly phase: string;
  readonly spec: string;
  readonly model: string;
  readonly minRemainingPercent: number;
  readonly paths: readonly string[];
}

function option(name: string): string | null {
  const prefix = `--${name}=`;
  const found = process.argv.find((argument) => argument.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

function required(name: string): string {
  const value = option(name);
  if (!value) throw new Error(`Give --${name}=<value>.`);
  return value;
}

function readOptions(): AuditOptions {
  const minimum = Number(option("min-remaining") ?? DEFAULT_MIN_REMAINING_PERCENT);
  if (!Number.isFinite(minimum) || minimum < 0 || minimum > 100) {
    throw new Error("--min-remaining must be a percentage from 0 to 100.");
  }
  return {
    base: required("base"),
    head: option("head") ?? "HEAD",
    phase: required("phase"),
    spec: resolve(required("spec")),
    model: option("model") ?? DEFAULT_MODEL,
    minRemainingPercent: minimum,
    paths: (option("paths") ?? "")
      .split(",")
      .map((path) => path.trim())
      .filter(Boolean),
  };
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function geminiRemainingPercents(usage: string): number[] {
  const remaining: number[] = [];
  for (const line of usage.split("\n")) {
    if (!line.startsWith("Gemini Models")) continue;
    const match = /(\d+(?:\.\d+)?)%/.exec(line);
    if (match?.[1]) remaining.push(Number(match[1]));
  }
  return remaining;
}

function checkQuota(minimum: number): void {
  const usage = spawnSync("agy", ["usage"], { encoding: "utf8", timeout: USAGE_TIMEOUT_MS });
  if (usage.status !== 0) throw new Error(`agy usage failed: ${usage.stderr.trim() || "no output"}`);
  const remaining = geminiRemainingPercents(usage.stdout);
  if (remaining.length === 0) throw new Error("agy usage shows no Gemini quota line. Sign in with agy login.");
  const lowest = Math.min(...remaining);
  logger.info(`Gemini quota: ${lowest}% left in the tightest window.`);
  if (lowest < minimum) {
    throw new Error(
      `Gemini quota is at ${lowest}%, below the ${minimum}% floor. Wait for the reset, then run the audit again.`,
    );
  }
}

function checkReserve(ignore: boolean): void {
  const check = spawnSync("sh", [MARION_AGY, "--check"], { encoding: "utf8", timeout: RESERVE_CHECK_TIMEOUT_MS });
  const line = check.stdout.trim() || check.stderr.trim();
  if (check.status === RESERVE_PAUSED_EXIT) {
    if (!ignore) throw new Error(`${line} Wait for the reset, or run again with --ignore-reserve.`);
    logger.warn(`${line} The audit runs anyway because of --ignore-reserve.`);
    return;
  }
  if (check.status !== 0) throw new Error(`marion-agy --check failed (status ${String(check.status)}): ${line}`);
  logger.info(line);
}

function git(args: readonly string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: DIFF_BUFFER_BYTES });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

function auditPrompt(options: AuditOptions, diffFile: string, statFile: string): string {
  return [
    "You are an independent, read-only code auditor. You did not write this change. Do not change, create or delete any file.",
    `Repository: the current folder. The change under audit is the git range ${options.base}..${options.head}.`,
    `The full unified diff is in the file ${diffFile}. The list of changed files is in ${statFile}. Read the diff in parts, and open the real source files to check each suspicion.`,
    `The specification is ${options.spec}. Audit only the part named "${options.phase}" and the "HARD NON-NEGOTIABLE SAFETY RULES" section. The repository rules are in AGENTS.md at the root and in each folder.`,
    `Use your file reading and search tools. The only shell commands that this session accepts are: ${READ_ONLY_COMMANDS.join(", ")}. Run one plain command at a time, with no pipe, no redirect and no chained command. Any other command is refused and ends the audit with no report.`,
    "Report only problems that you verified in the code. Check strictly for:",
    "(a) regressions: behavior that worked before the change and is now broken, including data loss, races and broken callers;",
    "(b) over-refactoring or architectural drift: changes that the specification did not ask for and that add risk;",
    "(c) stubs, mocked-away or half-wired requirements, silent catch blocks, ignored errors, weakened or skipped tests, new lint or dead-code suppressions;",
    "(d) divergence from the specification: a requirement of this phase that is missing, partial or implemented differently.",
    "Give the whole report in your final answer. Do not put it in a plan, an artifact or a file, and do not ask for approval.",
    ...(options.paths.length > 0
      ? [
          `This audit covers only these paths: ${options.paths.join(", ")}. Other audits cover the rest of the change. Read the other files when you need them to check a finding.`,
        ]
      : []),
    "Output format, plain text: first line is either `VERDICT: PASS` or `VERDICT: FINDINGS <count>`.",
    "Then one block per finding: `[severity high|medium|low] [category a|b|c|d] path:line` on the first line, then `Evidence:` with what the code does, `Why it matters:` in one sentence, and `Fix:` with the smallest correct change.",
    "Do not report style preferences. Do not repeat a finding. If you could not check an area, list it under `NOT CHECKED:` at the end.",
  ].join("\n");
}

const options = readOptions();
checkReserve(process.argv.includes("--ignore-reserve"));
checkQuota(options.minRemainingPercent);

const name = slug([options.phase, option("part") ?? ""].join(" "));
const diffFile = resolve(AUDIT_FOLDER, `${name}.diff`);
const statFile = resolve(AUDIT_FOLDER, `${name}.files.txt`);
const reportFile = resolve(AUDIT_FOLDER, `${name}.md`);
mkdirSync(dirname(diffFile), { recursive: true });

const range = `${options.base}..${options.head}`;
const scope = options.paths.length > 0 ? ["--", ...options.paths] : [];
writeFileSync(diffFile, git(["diff", range, ...scope]), "utf8");
writeFileSync(statFile, git(["diff", "--stat=200", range, ...scope]), "utf8");

logger.info(`Asking ${options.model} to audit ${range} for ${options.phase}.`);
const audit = spawnSync(
  "agy",
  [
    "--print",
    auditPrompt(options, diffFile, statFile),
    "--model",
    options.model,
    "--mode",
    "plan",
    "--settings",
    READ_ONLY_SETTINGS,
    "--add-dir",
    dirname(options.spec),
    "--output-format",
    "text",
  ],
  { encoding: "utf8", timeout: AUDIT_TIMEOUT_MS, maxBuffer: DIFF_BUFFER_BYTES },
);
if (audit.status !== 0) {
  throw new Error(`The Gemini audit failed (status ${String(audit.status)}): ${audit.stderr.trim() || "no output"}`);
}
const report = audit.stdout.trim();
if (!/^VERDICT: (PASS|FINDINGS \d+)/m.test(report)) {
  writeFileSync(reportFile, report, "utf8");
  throw new Error(
    `The Gemini audit gave no verdict line. Raw output is in ${reportFile}. ${audit.stderr.trim().slice(-600)}`,
  );
}
writeFileSync(reportFile, `${report}\n`, "utf8");
logger.info(`Audit report: ${reportFile}`);
logger.info(report.split("\n").find((line) => line.startsWith("VERDICT:")) ?? "");
