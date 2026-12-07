import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Result, Schema } from "effect";

const CLI_CANDIDATES = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/opt/homebrew/bin/tailscale",
  "/usr/local/bin/tailscale",
  "/usr/bin/tailscale",
];

const CLI_TIMEOUT_MS = 20_000;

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

const findCli = Effect.fn("Tailscale.findCli")(function* () {
  for (const candidate of CLI_CANDIDATES) {
    const found = yield* Effect.tryPromise(() => access(candidate)).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (found) return candidate;
  }
  return null;
});

function runCli(args: readonly string[]): Effect.Effect<string, TailscaleCommandFailed> {
  return findCli().pipe(
    Effect.flatMap((cli) =>
      cli === null
        ? Effect.fail(new TailscaleCommandFailed({ cause: new Error("Tailscale is not installed.") }))
        : Effect.tryPromise({
            try: () => run(cli, args),
            catch: (cause) => new TailscaleCommandFailed({ cause }),
          }),
    ),
  );
}

function parseJsonRecord(text: string): DynamicRecord | null {
  try {
    const parsed = JSON.parse(text);
    return isDynamicRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTailscaleNode(statusJson: DynamicRecord | null): TailscaleNode {
  if (!isDynamicRecord(statusJson) || statusJson.BackendState !== "Running") return { kind: "offline" };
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

export function createTailscaleAdapter(): TailscaleAdapter {
  return {
    node: Effect.fn("Tailscale.node")(function* () {
      const cli = yield* findCli();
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
    serve: (httpsPort, target) => runCli(["serve", "--bg", `--https=${httpsPort}`, target]).pipe(Effect.asVoid),
    unserve: (httpsPort) => runCli(["serve", `--https=${httpsPort}`, "off"]).pipe(Effect.asVoid),
  };
}
