import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import type { Page } from "playwright-core";
import { marionCodeBuilderModel } from "../src/backend/agent/coder-relay-rules";
import { type BuilderThreadOutcome, BuilderThreadRuns } from "../src/main/marion-code/builder-thread-runs";
import { MarionCodeClient } from "../src/main/marion-code/marion-code-client";
import type { MarionCodeConnection } from "../src/main/marion-code/marion-code-service";
import type { MarionCodeRuntimeMode } from "../src/main/marion-code/marion-code-wire";

const GIT_AUTHOR = ["-c", "user.email=phone-test@example.invalid", "-c", "user.name=Phone Test"];

export interface BuilderClient {
  client: MarionCodeClient;
  threads: BuilderThreadRuns;
}

export interface StartedThread {
  ready: Promise<string>;
  outcome: Promise<BuilderThreadOutcome>;
  controller: AbortController;
}

export async function codeConnection(desktop: Page): Promise<MarionCodeConnection> {
  const status = await desktop.evaluate(() => window.marion.marionCode.ensureStarted());
  if (!status.url) throw new Error(`Marion Code is ${status.state}.`);
  const url = new URL(status.url);
  return { baseUrl: url.origin, token: new URLSearchParams(url.hash.slice(1)).get("token") ?? "" };
}

export function gitFolder(root: string, name: string): string {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "README.md"), "# Phone test\n");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: folder });
  execFileSync("git", [...GIT_AUTHOR, "add", "."], { cwd: folder });
  execFileSync("git", [...GIT_AUTHOR, "commit", "-q", "-m", "Start"], { cwd: folder });
  return folder;
}

export function builderClient(connection: () => Promise<MarionCodeConnection>): BuilderClient {
  const client = new MarionCodeClient({
    connect: () => Effect.promise(connection),
    reconnectDelaysMs: [200, 500, 1_000],
  });
  return { client, threads: new BuilderThreadRuns(client) };
}

export function startThread(
  threads: BuilderThreadRuns,
  folder: string,
  title: string,
  prompt: string,
  runtimeMode: MarionCodeRuntimeMode,
): StartedThread {
  const controller = new AbortController();
  const ready = Promise.withResolvers<string>();
  const outcome = Effect.runPromise(
    threads.run({
      runId: `phone-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`,
      folder,
      title,
      prompt,
      newThreadPrompt: prompt,
      threadId: null,
      modelSelection: marionCodeBuilderModel("codex", "gpt-5.5", "medium"),
      runtimeMode,
      worktree: null,
      signal: controller.signal,
      stallTimeoutMs: 600_000,
      threadReady: (thread) => ready.resolve(thread.threadId),
      progress: () => undefined,
    }),
  );
  outcome.catch((error: unknown) => ready.reject(error));
  return { ready: ready.promise, outcome, controller };
}
