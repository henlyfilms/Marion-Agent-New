import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { type BuilderThreadHarness, startBuilderThreadHarness } from "../builder-thread-fakes/harness";
import { InspectorClient } from "../dev-automation/inspector-client";
import { findFreePort } from "../dev-services";
import type { PhoneRealPage } from "../phone-real-page-harness";
import { replaceFakeCodex } from "./fake-codex";

export const REPOSITORY = resolve(import.meta.dirname, "../..");
export const OUT = join(REPOSITORY, ".marion-build", "test-room");
const LOGS = join(OUT, "logs");

interface Requirement {
  readonly id: string;
  readonly text: string;
  readonly prove: (room: RoomContext) => Promise<string>;
}

export interface Room {
  readonly number: number;
  readonly title: string;
  readonly requirements: readonly Requirement[];
}

export interface ScriptRun {
  readonly name: string;
  readonly exitCode: number;
  readonly log: string;
  readonly report: DynamicRecord | null;
  readonly entries: readonly DynamicRecord[] | null;
  readonly durationMs: number;
}

interface CheckEntry {
  readonly name: string;
  readonly passed: boolean;
}

export interface VitestRun {
  readonly exitCode: number;
  readonly tests: ReadonlyArray<{ readonly file: string; readonly title: string; readonly passed: boolean }>;
}

interface ScriptOptions {
  readonly report: string | null;
  readonly args?: readonly string[];
}

export interface TestApp extends PhoneRealPage {
  readonly inspector: InspectorClient;
  readonly codexLogPath: string;
}

export class ProofFailed extends Error {}

export function expect(condition: boolean, message: string): asserts condition {
  if (!condition) throw new ProofFailed(message);
}

function runProcess(
  command: string,
  args: readonly string[],
  logPath: string,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  mkdirSync(LOGS, { recursive: true });
  const log = openSync(logPath, "w", 0o600);
  return new Promise((done, fail) => {
    const child = spawn(command, [...args], { cwd, env, stdio: ["ignore", log, log] });
    child.once("error", (error) => {
      closeSync(log);
      fail(error);
    });
    child.once("exit", (code, signal) => {
      closeSync(log);
      done(code ?? (signal ? 128 : 1));
    });
  });
}

interface ParsedReport {
  readonly report: DynamicRecord | null;
  readonly entries: readonly DynamicRecord[] | null;
}

function readReport(path: string | null): ParsedReport {
  if (path === null || !existsSync(path)) return { report: null, entries: null };
  const parsed = JSON.parse(readFileSync(path, "utf8"));
  if (Array.isArray(parsed)) return { report: null, entries: parsed.filter(isDynamicRecord) };
  return { report: isDynamicRecord(parsed) ? parsed : null, entries: null };
}

function logTail(path: string, lines = 12): string {
  if (!existsSync(path)) return "";
  return readFileSync(path, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
}

export class RoomContext {
  readonly #scripts = new Map<string, Promise<ScriptRun>>();
  readonly #vitest = new Map<string, Promise<VitestRun>>();
  #builders: Promise<BuilderThreadHarness> | null = null;
  #app: Promise<TestApp> | null = null;
  #stopApp: (() => Promise<void>) | null = null;
  #inspector: InspectorClient | null = null;
  #appRoot: string | null = null;
  readonly temporaryFolders: string[] = [];

  script(name: string, options: ScriptOptions): Promise<ScriptRun> {
    const key = `${name} ${(options.args ?? []).join(" ")}`;
    const known = this.#scripts.get(key);
    if (known) return known;
    const started = this.#runScript(name, options);
    this.#scripts.set(key, started);
    return started;
  }

  async #runScript(name: string, options: ScriptOptions): Promise<ScriptRun> {
    const reportPath = options.report === null ? null : join(REPOSITORY, options.report);
    if (reportPath) rmSync(reportPath, { force: true });
    const log = join(LOGS, `${name}.log`);
    const started = Date.now();
    const exitCode = await runProcess(
      process.execPath,
      [join("scripts", `${name}.ts`), ...(options.args ?? [])],
      log,
      REPOSITORY,
    );
    return { name, exitCode, log, ...readReport(reportPath), durationMs: Date.now() - started };
  }

  command(name: string, executable: string, args: readonly string[]): Promise<ScriptRun> {
    const key = `command ${name}`;
    const known = this.#scripts.get(key);
    if (known) return known;
    const started = (async () => {
      const log = join(LOGS, `${name}.log`);
      const begun = Date.now();
      const exitCode = await runProcess(executable, args, log, REPOSITORY);
      return { name, exitCode, log, report: null, entries: null, durationMs: Date.now() - begun };
    })();
    this.#scripts.set(key, started);
    return started;
  }

  vitest(files: readonly string[]): Promise<VitestRun> {
    const key = files.join(" ");
    const known = this.#vitest.get(key);
    if (known) return known;
    const started = this.#runVitest(files);
    this.#vitest.set(key, started);
    return started;
  }

  async #runVitest(files: readonly string[]): Promise<VitestRun> {
    const marionCode = files.every((file) => file.startsWith("marion-code/apps/web/"));
    const cwd = marionCode ? join(REPOSITORY, "marion-code/apps/web") : REPOSITORY;
    const binary = marionCode ? join(cwd, "node_modules/.bin/vp") : join(REPOSITORY, "node_modules/.bin/vitest");
    const name = `vitest-${files.map((file) => file.split("/").at(-1)).join("+")}`;
    const output = join(LOGS, `${name}.json`);
    rmSync(output, { force: true });
    const localFiles = files.map((file) => relative(cwd, join(REPOSITORY, file)));
    const args = marionCode
      ? ["test", "run", "--project", "unit", ...localFiles, "--reporter=json", `--outputFile=${output}`]
      : ["run", ...localFiles, "--reporter=json", `--outputFile=${output}`];
    const exitCode = await runProcess(binary, args, join(LOGS, `${name}.log`), cwd);
    const parsed = readReport(output).report;
    const tests: { file: string; title: string; passed: boolean }[] = [];
    if (parsed && Array.isArray(parsed.testResults)) {
      for (const fileResult of parsed.testResults) {
        if (!isDynamicRecord(fileResult) || !Array.isArray(fileResult.assertionResults)) continue;
        const file = typeof fileResult.name === "string" ? relative(REPOSITORY, fileResult.name) : "";
        for (const assertion of fileResult.assertionResults) {
          if (!isDynamicRecord(assertion)) continue;
          tests.push({
            file,
            title: typeof assertion.fullName === "string" ? assertion.fullName : String(assertion.title),
            passed: assertion.status === "passed",
          });
        }
      }
    }
    return { exitCode, tests };
  }

  builders(): Promise<BuilderThreadHarness> {
    this.#builders ??= startBuilderThreadHarness("marion-test-room-builders");
    return this.#builders;
  }

  async app(): Promise<TestApp> {
    if (this.#app) return this.#app;
    this.#app = (async () => {
      const harness = await import("../phone-real-page-harness");
      const root = await mkdtemp(join(tmpdir(), "marion-test-room-app-"));
      this.#appRoot = root;
      const inspectorPort = await findFreePort();
      const earlierOptions = process.env.NODE_OPTIONS;
      process.env.NODE_OPTIONS = `--inspect=127.0.0.1:${inspectorPort}`;
      const page = await harness.startPhoneRealPage({ root }).finally(() => {
        if (earlierOptions === undefined) delete process.env.NODE_OPTIONS;
        else process.env.NODE_OPTIONS = earlierOptions;
      });
      this.#stopApp = page.stop;
      const codexLogPath = join(root, "test-room-codex.jsonl");
      const codexPath = join(root, "codex", "codex");
      await replaceFakeCodex(codexPath, codexLogPath);
      await stopEarlierCodex(page.appPid, codexPath);
      const inspector = await InspectorClient.connect(inspectorPort);
      this.#inspector = inspector;
      expect((await inspector.evaluate("process.type")) === "browser", "The inspector is not on the main process.");
      return { ...page, inspector, codexLogPath };
    })();
    return this.#app;
  }

  async captureApp(name: string): Promise<string | null> {
    const app = await this.#app?.catch(() => null);
    if (!app) return null;
    const path = join(OUT, `${name}.png`);
    mkdirSync(OUT, { recursive: true });
    return app.desktop.screenshot({ path, timeout: 5_000 }).then(
      () => path,
      () => null,
    );
  }

  async temporaryFolder(name: string): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), `marion-test-room-${name}-`));
    this.temporaryFolders.push(folder);
    return folder;
  }

  async dispose(): Promise<string[]> {
    const problems: string[] = [];
    if (this.#app) {
      try {
        await this.#app.catch(() => null);
        this.#inspector?.close();
        await this.#stopApp?.();
      } catch (error) {
        problems.push(`The test app did not stop: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (this.#builders) {
      try {
        const builders = await this.#builders;
        await builders.dispose();
      } catch (error) {
        problems.push(`The Builder harness did not stop: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const folder of [...this.temporaryFolders, ...(this.#appRoot ? [this.#appRoot] : [])])
      rmSync(folder, { recursive: true, force: true });
    return problems;
  }
}

function descendants(rootPid: number): Map<number, string> {
  const rows = execFileSync("/bin/ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] ?? "" }] : [];
    });
  const found = new Map<number, string>();
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const row of rows.filter((candidate) => candidate.parent === parent && !found.has(candidate.pid))) {
      found.set(row.pid, row.command);
      queue.push(row.pid);
    }
  }
  return found;
}

async function stopEarlierCodex(appPid: number, codexPath: string): Promise<void> {
  const running = [...descendants(appPid)].filter(([, command]) => command.includes(codexPath)).map(([pid]) => pid);
  for (const pid of running) process.kill(pid, "SIGTERM");
  const deadline = Date.now() + 10_000;
  while (running.some((pid) => descendants(appPid).has(pid))) {
    expect(Date.now() < deadline, `The earlier fake Codex ${running.join(", ")} did not stop.`);
    await new Promise((done) => setTimeout(done, 100));
  }
}

function entryName(entry: DynamicRecord[string]): string | null {
  if (typeof entry === "string") return entry;
  if (isDynamicRecord(entry) && typeof entry.name === "string") return entry.name;
  return null;
}

function reportPassed(report: DynamicRecord | null): boolean {
  return report !== null && (report.passed === true || report.ok === true);
}

function checksOf(run: ScriptRun, key = "checks"): CheckEntry[] {
  const report = run.report;
  if (!report) return [];
  const list = report[key] ?? report.steps ?? report.cases;
  if (!Array.isArray(list)) return [];
  const whole = reportPassed(report) && run.exitCode === 0;
  return list.flatMap((entry) => {
    const name = entryName(entry);
    if (name === null) return [];
    const flag = isDynamicRecord(entry) ? (entry.passed ?? entry.ok) : undefined;
    return [{ name, passed: typeof flag === "boolean" ? flag : whole }];
  });
}

function scriptFailure(run: ScriptRun): string {
  const tail = logTail(run.log, 6).replaceAll("\n", " | ");
  return `${run.name} exit ${run.exitCode}; log ${relative(REPOSITORY, run.log)}: ${tail}`;
}

export function requireChecks(run: ScriptRun, patterns: readonly RegExp[], key = "checks"): string {
  expect(run.exitCode === 0, `${run.name} did not exit with code 0. ${scriptFailure(run)}`);
  const checks = checksOf(run, key);
  expect(checks.length > 0, `No checks in the report. ${scriptFailure(run)}`);
  const proven: string[] = [];
  for (const pattern of patterns) {
    const matches = checks.filter((check) => pattern.test(check.name));
    expect(matches.length > 0, `${run.name} has no check that matches ${pattern}. ${scriptFailure(run)}`);
    const failed = matches.filter((check) => !check.passed);
    expect(
      failed.length === 0,
      `${run.name}: ${failed.map((check) => `"${check.name}"`).join(", ")} did not pass. ${scriptFailure(run)}`,
    );
    proven.push(...matches.map((check) => check.name));
  }
  return `${run.name}: ${[...new Set(proven)].length} checks passed (${[...new Set(proven)]
    .slice(0, 4)
    .map((name) => `"${name}"`)
    .join("; ")}${proven.length > 4 ? "; ..." : ""})`;
}

export function requireReport(run: ScriptRun): DynamicRecord {
  expect(run.report !== null, `${run.name} wrote no report. ${scriptFailure(run)}`);
  expect(reportPassed(run.report) && run.exitCode === 0, `${run.name} did not pass. ${scriptFailure(run)}`);
  return run.report;
}

export function requireTests(run: VitestRun, file: string, patterns: readonly RegExp[]): string {
  const tests = run.tests.filter((test) => test.file === file);
  expect(tests.length > 0, `Vitest ran no test in ${file} (exit ${run.exitCode}).`);
  const failed = tests.filter((test) => !test.passed);
  expect(failed.length === 0, `${file}: ${failed.map((test) => `"${test.title}"`).join(", ")} failed.`);
  for (const pattern of patterns)
    expect(
      tests.some((test) => pattern.test(test.title)),
      `${file} has no test that matches ${pattern}.`,
    );
  return `${file}: ${tests.length} tests passed`;
}

function valueAt(value: DynamicRecord | null, path: readonly string[]): DynamicRecord[string] {
  let current: DynamicRecord[string] = value;
  for (const key of path) {
    if (!isDynamicRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

export function recordAt(value: DynamicRecord | null, ...path: string[]): DynamicRecord | null {
  const found = valueAt(value, path);
  return isDynamicRecord(found) ? found : null;
}

export function recordsAt(value: DynamicRecord | null, ...path: string[]): DynamicRecord[] {
  const found = valueAt(value, path);
  return Array.isArray(found) ? found.filter(isDynamicRecord) : [];
}

export function numberAt(value: DynamicRecord | null, ...path: string[]): number | null {
  const found = valueAt(value, path);
  return typeof found === "number" ? found : null;
}

export function booleanAt(value: DynamicRecord | null, ...path: string[]): boolean | null {
  const found = valueAt(value, path);
  return typeof found === "boolean" ? found : null;
}

export function stringAt(value: DynamicRecord | null, ...path: string[]): string | null {
  const found = valueAt(value, path);
  return typeof found === "string" ? found : null;
}
