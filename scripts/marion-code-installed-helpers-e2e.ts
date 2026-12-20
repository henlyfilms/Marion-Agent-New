import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { FuseV1Options, FuseVersion, flipFuses, getCurrentFuseWire } from "@electron/fuses";
import { Effect, Schema } from "effect";
import WebSocket from "ws";
import { parse as parseYaml } from "yaml";
import type { ProbeCase } from "../marion-code/apps/server/scripts/installed-helpers-input";
import type { MarionCodeConnection, MarionCodeSpawner } from "../src/main/marion-code/marion-code-service";
import {
  decodeRpcFrames,
  MARION_CODE_PROTOCOL_VERSION,
  rpcFailureText,
} from "../src/main/marion-code/marion-code-wire";
import { runBuilder, startBuilderThreadHarness } from "./builder-thread-fakes/harness";

const ROOT = resolve(import.meta.dirname, "..");
const RUNTIME_ROOT_PREFIX = "--runtime-root=";
const REPORT_PREFIX = "--report=";
const MIN_FREE_BYTES = 2 * 1024 ** 3;
const HELPER_REFUSAL = "This is a helper executable and cannot be launched directly";
const REQUEST_VARIABLE = "MARION_INSTALLED_HELPERS_REQUEST";

const decodeBuilderConfig = Schema.decodeUnknownSync(
  Schema.Struct({ electronFuses: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)) }),
);
const ProbeRunSchema = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  stdout: Schema.String,
  stderr: Schema.String,
  error: Schema.NullOr(Schema.String),
});
const decodeProbeReport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      canRunSelf: Schema.Boolean,
      electron: Schema.optionalKey(Schema.String),
      processType: Schema.optionalKey(Schema.String),
      outcomes: Schema.Array(Schema.Struct({ name: Schema.String, legacy: ProbeRunSchema, current: ProbeRunSchema })),
    }),
  ),
);
const decodeMessages = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)));

interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

const checks: Check[] = [];

function argument(prefix: string): string | undefined {
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function record(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}\n`);
}

async function check(name: string, body: () => Promise<string>): Promise<void> {
  try {
    record(name, true, await body());
  } catch (error) {
    record(name, false, error instanceof Error ? error.message : String(error));
  }
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function run(command: string, args: readonly string[], cwd?: string): string {
  return execFileSync(command, [...args], { encoding: "utf8", ...(cwd ? { cwd } : {}) });
}

function requireFreeSpace(folder: string): void {
  const stats = statfsSync(folder);
  const free = stats.bavail * stats.bsize;
  if (free < MIN_FREE_BYTES) {
    throw new Error(`Only ${Math.round(free / 1024 ** 2)} MB free in ${folder}; 2 GB are needed.`);
  }
}

function electronApp(): string {
  const binary = createRequire(import.meta.url)("electron");
  if (typeof binary !== "string" || !existsSync(binary)) throw new Error("The Electron binary is not installed.");
  return resolve(binary, "..", "..", "..");
}

function copyRuntime(runtimeRoot: string, scratch: string): string {
  if (!existsSync(join(runtimeRoot, "dist", "bin.mjs"))) {
    throw new Error(`No staged Marion Code runtime at ${runtimeRoot}. Run bun run marion-code:stage.`);
  }
  const target = join(scratch, "marion-code");
  run("cp", ["-cR", runtimeRoot, target]);
  expect(
    relative(realpathSync(ROOT), realpathSync(target)).startsWith(".."),
    "The runtime copy is inside the repository.",
  );
  return join(target, "dist");
}

function bundle(entry: string, outfile: string, format: "cjs" | "esm"): void {
  const result = spawnSync(
    process.execPath,
    ["build", entry, "--target=node", `--format=${format}`, "--external=electron", `--outfile=${outfile}`],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(`Could not bundle ${entry}: ${result.stderr}`);
}

const FUSE_KEYS: Readonly<Record<string, FuseV1Options>> = {
  runAsNode: FuseV1Options.RunAsNode,
  enableCookieEncryption: FuseV1Options.EnableCookieEncryption,
  enableNodeOptionsEnvironmentVariable: FuseV1Options.EnableNodeOptionsEnvironmentVariable,
  enableNodeCliInspectArguments: FuseV1Options.EnableNodeCliInspectArguments,
  loadBrowserProcessSpecificV8Snapshot: FuseV1Options.LoadBrowserProcessSpecificV8Snapshot,
  grantFileProtocolExtraPrivileges: FuseV1Options.GrantFileProtocolExtraPrivileges,
};

function shippedFuses(): Partial<Record<FuseV1Options, boolean>> {
  const config = decodeBuilderConfig(parseYaml(readFileSync(join(ROOT, "electron-builder.yml"), "utf8")));
  const fuses: Partial<Record<FuseV1Options, boolean>> = {};
  for (const [key, value] of Object.entries(config.electronFuses ?? {})) {
    const fuse = FUSE_KEYS[key];
    if (fuse !== undefined) fuses[fuse] = value;
  }
  if (fuses[FuseV1Options.RunAsNode] !== false) throw new Error("electron-builder.yml no longer turns runAsNode off.");
  return fuses;
}

async function buildInstalledApp(scratch: string): Promise<{ executable: string; probe: string }> {
  const app = join(scratch, "Installed.app");
  run("cp", ["-cR", electronApp(), app]);
  const resources = join(app, "Contents", "Resources");
  rmSync(join(resources, "default_app.asar"), { force: true });
  const source = join(resources, "app");
  mkdirSync(source);
  bundle("scripts/installed-helpers-app/main.ts", join(source, "main.js"), "cjs");
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "marion-installed-helpers", main: "main.js" }));
  const probe = join(scratch, "probe.cjs");
  bundle("marion-code/apps/server/scripts/installed-helpers-probe.ts", probe, "cjs");
  run("plutil", ["-replace", "LSUIElement", "-bool", "true", join(app, "Contents", "Info.plist")]);
  const executable = join(app, "Contents", "MacOS", "Electron");
  await flipFuses(executable, { version: FuseVersion.V1, ...shippedFuses() });
  const wire = await getCurrentFuseWire(executable);
  expect(wire[FuseV1Options.RunAsNode] === 48, "The RunAsNode fuse of the copy is not off.");
  run("codesign", ["--force", "--deep", "--sign", "-", app]);
  return { executable, probe };
}

function launch(executable: string, request: unknown, environment: NodeJS.ProcessEnv, scratch: string): ChildProcess {
  const requestPath = join(mkdtempSync(join(scratch, "request-")), "request.json");
  writeFileSync(requestPath, JSON.stringify(request));
  return spawn(executable, [], {
    env: { ...environment, [REQUEST_VARIABLE]: requestPath },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function installedAppSpawner(
  executable: string,
  scratch: string,
  userData: string,
  extra: NodeJS.ProcessEnv,
): MarionCodeSpawner {
  return (entryPath, args, env, cwd) => {
    const next = Number(env.GIT_CONFIG_COUNT || 0);
    const child = launch(
      executable,
      { mode: "server", entryPath, args: [...args], cwd, userData },
      {
        ...env,
        ...extra,
        GIT_CONFIG_COUNT: String(next + 1),
        [`GIT_CONFIG_KEY_${next}`]: "marion.testEmptyValue",
        [`GIT_CONFIG_VALUE_${next}`]: "",
      },
      scratch,
    );
    return {
      onOutput: (listener) => {
        child.stdout?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
        child.stderr?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      },
      onExit: (listener) => {
        child.once("exit", (code) => listener(code));
      },
      kill: () => {
        if (child.exitCode === null) child.kill("SIGTERM");
      },
      forceKill: () => {
        if (child.exitCode === null) child.kill("SIGKILL");
      },
    };
  };
}

function writeDocx(path: string, text: string): void {
  const folder = mkdtempSync(join(dirname(path), "docx-"));
  const files: Record<string, string> = {
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), content);
  }
  run("/usr/bin/zip", ["-q", "-X", "-r", path, "[Content_Types].xml", "_rels", "word"], folder);
  rmSync(folder, { recursive: true, force: true });
}

function writeWorktreeContents(folder: string): void {
  mkdirSync(join(folder, "node_modules", "package", "lib"), { recursive: true });
  for (let index = 0; index < 200; index += 1) {
    writeFileSync(join(folder, "node_modules", "package", "lib", `file-${index}.js`), "module.exports = 1;\n");
  }
  writeFileSync(join(folder, "archive.asar"), "not a real archive");
  writeFileSync(join(folder, "README.md"), "# worktree\n");
  writeFileSync(join(folder, ".git"), "gitdir: /nowhere\n");
}

function writeClaudeSession(configDir: string, cwd: string, sessionId: string): void {
  const project = join(configDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  mkdirSync(project, { recursive: true });
  const base = { sessionId, cwd, version: "2.1.0", gitBranch: "", isSidechain: false, userType: "external" };
  const lines = [
    {
      ...base,
      type: "user",
      uuid: "00000000-0000-4000-8000-000000000001",
      parentUuid: null,
      timestamp: "2026-12-17T00:00:00.000Z",
      message: { role: "user", content: "Say hello from the installed app." },
    },
    {
      ...base,
      type: "assistant",
      uuid: "00000000-0000-4000-8000-000000000002",
      parentUuid: "00000000-0000-4000-8000-000000000001",
      timestamp: "2026-12-17T00:00:01.000Z",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: "Hello from the installed app." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
  ];
  writeFileSync(join(project, `${sessionId}.jsonl`), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  return new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`The installed app copy did not exit in ${timeoutMs} ms.`));
    }, timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
}

async function runProbe(executable: string, probe: string, scratch: string, distDir: string): Promise<void> {
  const work = join(scratch, "probe");
  mkdirSync(work);
  const environment = { PATH: "/usr/bin:/bin", HOME: join(scratch, "home") };
  const binMjs = join(distDir, "bin.mjs");
  const docx = join(work, "notes.docx");
  writeDocx(docx, "Installed app document text");
  const trees = { legacy: join(work, "tree-legacy"), current: join(work, "tree-current") };
  for (const tree of Object.values(trees)) writeWorktreeContents(tree);
  const claudeConfig = join(work, "claude-config");
  const claudeCwd = join(work, "claude-project");
  mkdirSync(claudeCwd, { recursive: true });
  const sessionId = "4f6f2f5e-1b9d-4c55-9b2a-0d6f3a1e9c11";
  writeClaudeSession(claudeConfig, claudeCwd, sessionId);
  const both = (request: ProbeCase["current"]) => ({ legacy: request, current: request });
  const cases: ProbeCase[] = [
    {
      name: "document text",
      ...both({
        entry: binMjs,
        args: ["__document-text", docx, ".docx"],
        environment,
        maxOldGenerationSizeMb: 192,
        maxStdoutBytes: 4 * 1024 * 1024 + 1024,
      }),
    },
    {
      name: "worktree contents removal",
      legacy: { entry: binMjs, args: ["__remove-worktree-contents", trees.legacy], environment },
      current: { entry: binMjs, args: ["__remove-worktree-contents", trees.current], environment },
    },
    {
      name: "Claude history",
      ...both({
        entry: join(distDir, "claude-history-worker.mjs"),
        args: ["getSessionMessages", sessionId, JSON.stringify({ dir: claudeCwd })],
        environment: { ...environment, CLAUDE_CONFIG_DIR: claudeConfig },
      }),
    },
  ];
  const outputPath = join(work, "probe-report.json");
  const inputPath = join(work, "probe-input.json");
  writeFileSync(inputPath, JSON.stringify({ outputPath, cases }));
  const child = launch(
    executable,
    { mode: "probe", probePath: probe, inputPath, userData: join(scratch, "user-data-probe") },
    environment,
    scratch,
  );
  let output = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  const code = await waitForExit(child, 180_000);
  if (code !== 0 || !existsSync(outputPath)) {
    record("probe ran in a utility process of the fuse-off copy", false, `exit ${code}: ${output.slice(-2000)}`);
    return;
  }
  const report = decodeProbeReport(readFileSync(outputPath, "utf8"));
  record(
    "probe ran in a utility process of the fuse-off copy",
    report.processType === "utility" && report.canRunSelf === false,
    `process.type=${report.processType}, Electron ${report.electron}, CanRunSelf=${report.canRunSelf}`,
  );
  for (const outcome of report.outcomes) {
    const legacyBroken =
      outcome.legacy.exitCode !== 0 &&
      (outcome.legacy.stderr.includes(HELPER_REFUSAL) || outcome.legacy.error !== null);
    record(
      `${outcome.name}: old run-as-node start fails`,
      legacyBroken,
      `exit ${outcome.legacy.exitCode}, ${(outcome.legacy.error ?? outcome.legacy.stderr).trim().slice(0, 200)}`,
    );
    const ok = outcome.current.exitCode === 0;
    let detail = `exit ${outcome.current.exitCode} ${(outcome.current.error ?? outcome.current.stderr).trim().slice(0, 300)}`;
    let passed = ok;
    if (outcome.name === "document text") {
      passed = ok && outcome.current.stdout.includes("Installed app document text");
      detail = `${detail} text=${JSON.stringify(outcome.current.stdout.slice(0, 80))}`;
    }
    if (outcome.name === "worktree contents removal") {
      const left = existsSync(trees.current) ? readdirSync(trees.current) : [];
      passed = ok && left.length === 1 && left[0] === ".git";
      detail = `${detail} left=${JSON.stringify(left)}`;
    }
    if (outcome.name === "Claude history") {
      const messages = ok ? decodeMessages(outcome.current.stdout) : [];
      passed = ok && messages.length === 2;
      detail = `${detail} messages=${messages.length}`;
    }
    record(`${outcome.name}: works in the fuse-off utility process`, passed, detail.trim());
  }
}

function rpc(connection: MarionCodeConnection, tag: string, payload: unknown): Promise<void> {
  return new Promise((resolveCall, reject) => {
    const url = new URL("/ws", connection.baseUrl);
    url.protocol = "ws:";
    url.searchParams.set("orchestrationProtocol", MARION_CODE_PROTOCOL_VERSION);
    const socket = new WebSocket(url, { headers: { authorization: `Bearer ${connection.token}` } });
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error(`${tag} did not answer.`));
    }, 120_000);
    socket.once("open", () => socket.send(JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] })));
    socket.on("message", (data: Buffer) => {
      for (const frame of decodeRpcFrames(JSON.parse(data.toString("utf8")))) {
        if (frame._tag !== "Exit" || String(frame.requestId) !== "1") continue;
        clearTimeout(timer);
        socket.close();
        if (frame.exit._tag === "Success") resolveCall();
        else reject(new Error(rpcFailureText(frame.exit) ?? `${tag} failed.`));
      }
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function runServerChecks(executable: string, scratch: string, distDir: string): Promise<void> {
  const harness = await startBuilderThreadHarness("installed-helpers", "127.0.0.1:9", {
    server: {
      entryPath: join(distDir, "bin.mjs"),
      spawner: (environment) =>
        installedAppSpawner(executable, scratch, join(scratch, "user-data-server"), environment),
    },
  });
  try {
    await check("Antigravity Builder starts in the fuse-off app", async () => {
      const folder = harness.repository("antigravity-repo");
      const relay = harness.relay();
      const { report } = await runBuilder(relay, harness.run(folder, { provider: "antigravity" }), 120_000);
      expect(report.status === "completed", `The run ended ${report.status}: ${report.error ?? ""}`);
      return `thread ${report.usage?.marionCodeThreadId ?? "?"}`;
    });
    await check("Antigravity gets the Marion Code tools over a transport the app can serve", async () => {
      const session = harness.fakeLog().find((entry) => entry.method === "session/new");
      expect(session, "The fake Antigravity CLI saw no session.");
      const names = session.mcpServers ?? [];
      const transports = session.mcpTransports ?? [];
      const index = names.indexOf("marion-code");
      expect(index >= 0, `No marion-code MCP server: ${JSON.stringify(names)}`);
      expect(transports[index] === "http", `marion-code uses ${transports[index]}`);
      return `servers ${JSON.stringify(names)} transports ${JSON.stringify(transports)}`;
    });
    await check("Worktree removal works in the fuse-off app", async () => {
      const repository = harness.repository("worktree-repo");
      const worktree = join(dirname(repository), "worktree-repo-tree");
      run("/usr/bin/git", ["-C", repository, "worktree", "add", "-q", "-b", "tree", worktree]);
      mkdirSync(join(worktree, "node_modules", "package"), { recursive: true });
      writeFileSync(join(worktree, "node_modules", "package", "index.js"), "module.exports = 1;\n");
      writeFileSync(join(worktree, "archive.asar"), "not a real archive");
      const connection = await Effect.runPromise(harness.service.connection());
      expect(connection, "Marion Code is not ready.");
      await rpc(connection, "vcs.removeWorktree", { cwd: repository, path: worktree, force: true });
      expect(!existsSync(worktree), "The worktree folder is still there.");
      const listed = run("/usr/bin/git", ["-C", repository, "worktree", "list", "--porcelain"]);
      expect(!listed.includes(worktree), "Git still lists the worktree.");
      return "folder and git metadata removed";
    });
  } finally {
    await harness.dispose();
  }
}

async function main(): Promise<void> {
  if (process.platform !== "darwin") throw new Error("This check needs macOS.");
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "marion-installed-helpers-")));
  const runtimeRoot = resolve(argument(RUNTIME_ROOT_PREFIX) ?? join(ROOT, ".marion-build", "marion-code"));
  const reportPath = resolve(
    argument(REPORT_PREFIX) ?? join(ROOT, ".marion-build", "marion-code-installed-helpers-e2e-report.json"),
  );
  const started = Date.now();
  try {
    requireFreeSpace(scratch);
    const distDir = copyRuntime(runtimeRoot, scratch);
    const { executable, probe } = await buildInstalledApp(scratch);
    record("fuse-off app copy", true, "shipped fuses set as in electron-builder.yml, except the two asar fuses");
    await runProbe(executable, probe, scratch, distDir);
    await runServerChecks(executable, scratch, distDir);
  } catch (error) {
    record("setup", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
  } finally {
    if (process.env.MARION_INSTALLED_HELPERS_KEEP === "1") process.stdout.write(`Kept ${scratch}\n`);
    else rmSync(scratch, { recursive: true, force: true });
  }
  mkdirSync(dirname(reportPath), { recursive: true });
  const failed = checks.filter((entry) => !entry.ok);
  writeFileSync(
    reportPath,
    `${JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        runtimeRoot,
        durationMs: Date.now() - started,
        passed: failed.length === 0,
        checks,
      },
      null,
      2,
    )}\n`,
  );
  process.stdout.write(`Report: ${reportPath}\n`);
  process.exit(failed.length === 0 ? 0 : 1);
}

await main();
