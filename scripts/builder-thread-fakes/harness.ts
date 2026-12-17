import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Effect, Option, Schema } from "effect";
import type {
  CoderRecovery,
  CoderRunReport,
  CoderRunStart,
  CoderRunUsage,
} from "../../src/backend/agent/personal-tools";
import { ToolOperationFailed } from "../../src/backend/agent/tool-operation";
import { startWorkRun } from "../../src/backend/agent/work-run-cards";
import { CoderRelay, type CoderRelayOptions } from "../../src/main/coder-relay";
import { BuilderThreadRuns } from "../../src/main/marion-code/builder-thread-runs";
import { MarionCodeClient } from "../../src/main/marion-code/marion-code-client";
import {
  type MarionCodeProcessHandle,
  MarionCodeService,
  type MarionCodeServiceOptions,
  type MarionCodeSpawner,
  nodeMarionCodeSpawner,
} from "../../src/main/marion-code/marion-code-service";

const REPOSITORY = resolve(import.meta.dirname, "../..");
const FAKES = import.meta.dirname;

export interface BuilderRunResult {
  report: CoderRunReport;
  progress: CoderRunUsage[];
}

const FakeLogEntrySchema = Schema.Struct({
  fake: Schema.optionalKey(Schema.String),
  method: Schema.optionalKey(Schema.String),
  notification: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  edited: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  mcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
  mcpTransports: Schema.optionalKey(Schema.Array(Schema.String)),
  argv: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  options: Schema.optionalKey(Schema.String),
  apiKey: Schema.optionalKey(Schema.Boolean),
  permission: Schema.optionalKey(Schema.Unknown),
});
type FakeLogEntry = typeof FakeLogEntrySchema.Type;
const decodeFakeLogEntry = Schema.decodeUnknownOption(FakeLogEntrySchema);

export interface BuilderThreadHarness {
  readonly root: string;
  readonly service: MarionCodeService;
  readonly client: MarionCodeClient;
  readonly threads: BuilderThreadRuns;
  repository(name: string): string;
  secondClient(): MarionCodeClient;
  relayPath(relay: CoderRelay): string;
  relay(options?: Partial<CoderRelayOptions>): CoderRelay;
  run(folder: string, overrides?: Partial<CoderRunStart>): CoderRunStart;
  fakeLog(): FakeLogEntry[];
  release(name: string): void;
  killServer(): void;
  breakServer(broken: boolean): void;
  geminiSpawned(): boolean;
  dispose(): Promise<void>;
}

function nodeBinary(): string {
  return execFileSync("/usr/bin/which", ["node"], { encoding: "utf8" }).trim();
}

function serverEntry(): string {
  const staged = join(REPOSITORY, ".marion-build", "marion-code", "dist", "bin.mjs");
  const source = join(REPOSITORY, "marion-code", "apps", "server", "dist", "bin.mjs");
  const entry = [staged, source].find((candidate) => existsSync(candidate));
  if (!entry) throw new Error("The Marion Code server is not built. Run bun run build:marion-code first.");
  return entry;
}

interface BuilderThreadHarnessServer {
  readonly entryPath: string;
  readonly spawner: (environment: NodeJS.ProcessEnv) => MarionCodeSpawner;
}

interface BuilderThreadHarnessOptions extends Pick<MarionCodeServiceOptions, "changed" | "providerCommandLinked"> {
  readonly server?: BuilderThreadHarnessServer;
}

export async function startBuilderThreadHarness(
  name: string,
  ollamaHost = "127.0.0.1:9",
  { server, ...serviceOptions }: BuilderThreadHarnessOptions = {},
): Promise<BuilderThreadHarness> {
  const root = mkdtempSync(join(tmpdir(), `${name}-`));
  const bin = join(root, "bin");
  const home = join(root, "home");
  const state = join(root, "state");
  const logPath = join(root, "fake-providers.jsonl");
  const geminiMarker = join(root, "gemini-spawned");
  for (const folder of [bin, home, state]) mkdirSync(folder, { recursive: true });
  const node = nodeBinary();
  const shim = (command: string, body: string) => {
    writeFileSync(join(bin, command), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, command), 0o755);
  };
  shim("agy", `BUILDER_FAKE_LOG="${logPath}" exec "${process.execPath}" "${join(FAKES, "agy.ts")}" "$@"`);
  shim("claude", `BUILDER_FAKE_LOG="${logPath}" exec "${node}" "${join(FAKES, "claude.cjs")}" "$@"`);
  shim("codex", `BUILDER_FAKE_LOG="${logPath}" exec "${process.execPath}" "${join(FAKES, "codex.ts")}" "$@"`);
  shim("gemini", `echo spawned >> "${geminiMarker}"\nexit 1`);
  const searchPath = [bin, dirname(node), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  const createSpawner = server?.spawner ?? ((environment) => nodeMarionCodeSpawner(node, environment));
  const spawnServer = createSpawner({ HOME: home, OLLAMA_HOST: ollamaHost });
  let running: MarionCodeProcessHandle | null = null;
  let broken = false;
  const service = new MarionCodeService({
    dataDir: join(root, "marion-code"),
    serverEntryPath: server?.entryPath ?? serverEntry(),
    spawner: (entryPath, ...rest) => {
      running = spawnServer(broken ? join(root, "broken-server.mjs") : entryPath, ...rest);
      return running;
    },
    restartDelaysMs: [200, 400, 800],
    launchPath: async () => searchPath,
    providerExecutable: (runtime) => {
      const command = join(bin, runtime === "antigravity" ? "agy" : runtime);
      return existsSync(command) ? command : null;
    },
    workingDirectory: root,
    readinessTimeoutMs: 60_000,
    ...serviceOptions,
  });
  const status = await Effect.runPromise(service.ensureStarted());
  if (status.state !== "ready") throw new Error(`Marion Code did not start: ${status.error ?? status.state}`);
  const clients: MarionCodeClient[] = [];
  const relays: CoderRelay[] = [];
  const relayPaths = new Map<CoderRelay, string>();
  const newClient = () => {
    const client = new MarionCodeClient({
      connect: (mode) => (mode === "start" ? service.startedConnection() : service.connection()),
      reconnectDelaysMs: [200, 500],
    });
    clients.push(client);
    return client;
  };
  const client = newClient();
  const threads = new BuilderThreadRuns(client);
  let relayCount = 0;
  return {
    root,
    service,
    client,
    threads,
    repository: (repositoryName) => {
      const folder = join(root, repositoryName);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "README.md"), `# ${repositoryName}\n`);
      const git = (...args: string[]) =>
        execFileSync("/usr/bin/git", [
          "-C",
          folder,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          ...args,
        ]);
      git("init", "-q", "-b", "main");
      git("add", ".");
      git("commit", "-q", "-m", "Start");
      return execFileSync("/bin/sh", ["-c", "pwd -P"], { cwd: folder, encoding: "utf8" }).trim();
    },
    secondClient: newClient,
    relayPath: (relay) => {
      const path = relayPaths.get(relay);
      if (!path) throw new Error("This relay has no path.");
      return path;
    },
    relay: (options = {}) => {
      relayCount += 1;
      const relayState = join(state, `relay-${relayCount}`);
      mkdirSync(relayState, { recursive: true });
      const path = join(relayState, "marion-coder-folders-v1.json");
      const relay = new CoderRelay({
        path,
        threads,
        prepare: () =>
          service
            .ensureStarted()
            .pipe(
              Effect.flatMap((current) =>
                current.state === "ready"
                  ? Effect.void
                  : Effect.fail(new ToolOperationFailed({ cause: new Error("Marion Code is not ready.") })),
              ),
            ),
        commandAvailable: (command) => service.commandAvailable(command),
        ...options,
      });
      relays.push(relay);
      relayPaths.set(relay, options.path ?? path);
      return relay;
    },
    run: (folder, overrides = {}) => {
      const runId = overrides.runId ?? Math.random().toString(16).slice(2, 18).padEnd(16, "0");
      const provider = overrides.provider ?? "antigravity";
      const card = startWorkRun({
        id: runId,
        kind: "coder",
        provider,
        model: overrides.model ?? "gemini-4-neon",
        effort: "medium",
        title: "Builder test run",
        folder,
        step: { kind: "start", detail: "Test" },
      });
      const recovery: CoderRecovery = { threadId: "conversation-1", turnId: "turn-1", card, handoff: "Test task" };
      return {
        runId,
        agentId: "agent-1",
        provider,
        model: "gemini-4-neon",
        effort: "medium",
        folder,
        prompt: "Reply with OK",
        newSession: false,
        label: "Builder test run",
        mcpServers: {},
        addDirs: [],
        recovery,
        ...overrides,
      };
    },
    fakeLog: () =>
      existsSync(logPath)
        ? readFileSync(logPath, "utf8")
            .split("\n")
            .filter((line) => line.trim() !== "")
            .flatMap((line) => Option.toArray(decodeFakeLogEntry(JSON.parse(line))))
        : [],
    release: (holdName) => writeFileSync(join(root, `release-${holdName}`), ""),
    killServer: () => running?.forceKill(),
    breakServer: (next) => {
      broken = next;
    },
    geminiSpawned: () => existsSync(geminiMarker),
    dispose: async () => {
      for (const relay of relays) relay.dispose();
      for (const open of clients) open.dispose();
      await Effect.runPromise(service.dispose());
      if (process.env.BUILDER_E2E_KEEP === "1") process.stdout.write(`Kept ${root}\n`);
      else rmSync(root, { recursive: true, force: true });
    },
  };
}

export function runBuilder(
  relay: CoderRelay,
  run: CoderRunStart,
  timeoutMs = 90_000,
  observe?: (usage: CoderRunUsage) => void,
): Promise<BuilderRunResult> {
  return new Promise((resolveRun, reject) => {
    const progress: CoderRunUsage[] = [];
    const timer = setTimeout(
      () => reject(new Error(`Builder run ${run.runId} did not end in ${timeoutMs} ms.`)),
      timeoutMs,
    );
    Effect.runPromise(
      relay.start(
        run,
        (report) => {
          clearTimeout(timer);
          resolveRun({ report, progress });
        },
        (usage) => {
          progress.push(usage);
          observe?.(usage);
        },
      ),
    ).catch((error: unknown) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

export async function waitUntil(check: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 100));
  }
}
