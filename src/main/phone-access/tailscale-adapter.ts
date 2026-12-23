import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result, Schema } from "effect";

const CLI_CANDIDATES = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/usr/bin/tailscale",
];

const CLI_TIMEOUT_MS = 20_000;

const logger = createMarionLogger("tailscale");

class TailscaleCommandFailed extends Schema.TaggedError<TailscaleCommandFailed>()("TailscaleCommandFailed", {
  cause: Schema.Defect(),
}) {}

type TailscaleNode = { kind: "missing" } | { kind: "offline" } | { kind: "online"; dnsName: string };

export interface TailscaleAdapter {
  node: () => Effect.Effect<TailscaleNode>;
  servedTarget: (dnsName: string, httpsPort: number) => Effect.Effect<string | null>;
  serve: (httpsPort: number, target: string) => Effect.Effect<void, TailscaleCommandFailed>;
  unserve: (httpsPort: number) => Effect.Effect<void, TailscaleCommandFailed>;
}

function run(cli: string, args: readonly string[]): Promise<string> {
  return new Promise((resolveRun, reject) => {
    execFile(cli, [...args], { timeout: CLI_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) reject(error);
      else resolveRun(stdout);
    });
  });
}

const findCli = Effect.fn("Tailscale.findCli")(function* (candidates: readonly string[]) {
  for (const candidate of candidates) {
    const found = yield* Effect.tryPromise(() => access(candidate)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (found) return candidate;
  }
  return null;
});

function needsAdministrator(error: unknown): boolean {
  return process.platform === "linux" && error instanceof Error && /access denied/iu.test(error.message);
}

function runShare(cli: string, args: readonly string[]): Promise<string> {
  return run(cli, args).catch((error: unknown) => {
    if (!needsAdministrator(error)) throw error;
    return run("/usr/bin/sudo", ["-n", cli, ...args]);
  });
}

function runCliFrom(
  candidates: readonly string[],
  args: readonly string[],
  command: typeof run = run,
): Effect.Effect<string, TailscaleCommandFailed> {
  return findCli(candidates).pipe(
    Effect.flatMap((cli) =>
      cli === null
        ? Effect.fail(new TailscaleCommandFailed({ cause: new Error("Tailscale is not installed.") }))
        : Effect.tryPromise({
            try: () => command(cli, args),
            catch: (cause) => new TailscaleCommandFailed({ cause }),
          }),
    ),
    Effect.tapError((error) =>
      Effect.sync(() =>
        logger.warn("A Tailscale command failed.", {
          command: args.slice(0, 2).join(" "),
          error: toLogValue(error.cause),
        }),
      ),
    ),
  );
}

function parseJsonRecord(text: string): DynamicRecord | null {
  try {
    const parsed = JSON.parse(text);
    return isDynamicRecord(parsed) ? parsed : null;
  } catch (error) {
    logger.warn("Tailscale sent an answer that could not be read.", toLogValue(error));
    return null;
  }
}

function parseTailscaleNode(statusJson: DynamicRecord | null): TailscaleNode {
  if (!isDynamicRecord(statusJson) || statusJson.BackendState !== "Running") {
    logger.info("Tailscale is not running.", {
      state:
        isDynamicRecord(statusJson) && typeof statusJson.BackendState === "string"
          ? statusJson.BackendState
          : "unknown",
    });
    return { kind: "offline" };
  }
  const self = statusJson.Self;
  if (!isDynamicRecord(self) || typeof self.DNSName !== "string" || self.DNSName.length === 0) {
    return { kind: "offline" };
  }
  return { kind: "online", dnsName: self.DNSName.replace(/\.$/u, "") };
}

function parseServedTarget(serveJson: DynamicRecord | null, dnsName: string, httpsPort: number): string | null {
  if (!isDynamicRecord(serveJson) || !isDynamicRecord(serveJson.Web)) return null;
  const site = serveJson.Web[`${dnsName}:${httpsPort}`];
  if (!isDynamicRecord(site) || !isDynamicRecord(site.Handlers)) return null;
  const root = site.Handlers["/"];
  return isDynamicRecord(root) && typeof root.Proxy === "string" ? root.Proxy : null;
}

export function createTailscaleAdapter(cliOverride: string | null = null): TailscaleAdapter {
  const candidates = cliOverride === null ? CLI_CANDIDATES : [cliOverride];
  const runCli = (args: readonly string[]) => runCliFrom(candidates, args);
  const share = (args: readonly string[]) => runCliFrom(candidates, args, runShare);
  return {
    node: Effect.fn("Tailscale.node")(function* () {
      const cli = yield* findCli(candidates);
      if (cli === null) return { kind: "missing" } as const;
      const output = yield* Effect.result(runCli(["status", "--json"]));
      if (Result.isFailure(output)) return { kind: "offline" } as const;
      return parseTailscaleNode(parseJsonRecord(output.success));
    }),
    servedTarget: Effect.fn("Tailscale.servedTarget")(function* (dnsName: string, httpsPort: number) {
      const output = yield* Effect.result(runCli(["serve", "status", "--json"]));
      if (Result.isFailure(output)) return null;
      return parseServedTarget(parseJsonRecord(output.success), dnsName, httpsPort);
    }),
    serve: (httpsPort, target) => share(["serve", "--bg", `--https=${httpsPort}`, target]).pipe(Effect.asVoid),
    unserve: (httpsPort) => share(["serve", `--https=${httpsPort}`, "off"]).pipe(Effect.asVoid),
  };
}
