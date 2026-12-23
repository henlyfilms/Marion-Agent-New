import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportedUsageWindows } from "@marion/team-client/plan-limits";
import { Effect, Exit } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { AcpCliRunner } from "./acp-client";
import { normalizeAccountUsage, quotaWindows } from "./agent/account-usage";
import { readAntigravityUsage } from "./antigravity-usage";
import { NO_BROWSER_SSH_CONNECTION } from "./browser-launch-guard";
import { ProviderClientOperationError } from "./provider-client-effects";

const SAMPLE_REPORT = JSON.stringify({
  status: "SUCCESS",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              window: "weekly",
              remaining_fraction: 0.32,
              reset_time: "2026-12-03T07:01:56Z",
            },
            {
              id: "gemini-5h",
              window: "5h",
              remaining_fraction: 0.97,
              reset_time: "2026-12-01T09:49:57Z",
            },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [{ id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }],
        },
      ],
    },
  },
});

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "marion-agy-usage-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("readAntigravityUsage", () => {
  it("stages the ACP OAuth token in a temporary HOME, omits ACP-only flags, and cleans up", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    const tokenBody = JSON.stringify({ token: { refresh_token: "test-token" }, auth_method: "consumer" });
    await writeFile(tokenFile, tokenBody, "utf8");

    let seenArgv: readonly string[] = [];
    let stagedHome: string | undefined;
    let stagedTokenContent = "";

    const runCli: AcpCliRunner = (argv, options) =>
      Effect.promise(async () => {
        seenArgv = argv;
        stagedHome = options.env?.HOME;
        expect(options.env?.USERPROFILE).toBe(stagedHome);
        stagedTokenContent = await readFile(
          join(stagedHome ?? "", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
          "utf8",
        );
        return SAMPLE_REPORT;
      });

    const result = await Effect.runPromise(
      readAntigravityUsage(runCli, {
        cli: { executable: "/fake/antigravity", version: "1.5.20-ok" },
        tokenFile,
        cwd: dir,
        model: "gemini-4-neon",
      }),
    );

    expect(seenArgv).toEqual(["--mode", "plan", "--print", "/usage", "--output-format", "json"]);
    expect(seenArgv.some((arg) => arg.includes("gemini-dir") || arg.includes("app-data-dir"))).toBe(false);
    expect(stagedTokenContent).toBe(tokenBody);
    expect(stagedHome).toBeTruthy();
    expect(existsSync(stagedHome ?? "")).toBe(false);
    expect(result.rateLimits?.limitId).toBe("antigravity");
    expect(result.rateLimits?.primary?.windowDurationMins).toBe(300);
    expect(Math.round(result.rateLimits?.primary?.usedPercent ?? 0)).toBe(3);
    expect(result.rateLimits?.secondary?.windowDurationMins).toBe(10_080);
    expect(Math.round(result.rateLimits?.secondary?.usedPercent ?? 0)).toBe(68);
    expect(result.groups?.find(({ name }) => name === "Claude and GPT models")).toMatchObject({
      primary: null,
      secondary: null,
    });
    const usage = normalizeAccountUsage(result);
    expect(usage.limits[0]?.groups?.flatMap((group) => reportedUsageWindows(group).map(() => group.name))).toEqual([
      "Gemini Models",
      "Gemini Models",
    ]);
    expect(quotaWindows(usage, "antigravity", "claude-gpt", "default").complete).toBe(false);
    expect(quotaWindows(usage, "antigravity", "gemini-4-neon", "default").complete).toBe(true);
    const mixed = {
      limits: usage.limits.map((limit) => ({
        ...limit,
        groups: [
          ...(limit.groups ?? []),
          { name: "Gemini Neon", models: ["gemini neon"], primary: null, secondary: null },
        ],
      })),
    };
    expect(quotaWindows(mixed, "antigravity", "gemini-4-neon", "default").complete).toBe(false);
  });

  it("returns empty usage without spawning or disabling the CLI when the token file is missing", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    let calls = 0;

    const runCli: AcpCliRunner = () =>
      Effect.sync(() => {
        calls += 1;
        return SAMPLE_REPORT;
      });

    const cli = { executable: "/fake/antigravity", version: "1.5.20-missing-token" };
    const first = await Effect.runPromise(readAntigravityUsage(runCli, { cli, tokenFile, cwd: dir, model: null }));
    expect(first.rateLimits).toBeNull();
    expect(calls).toBe(0);

    await writeFile(tokenFile, '{"token":{"refresh_token":"later"}}', "utf8");
    const second = await Effect.runPromise(readAntigravityUsage(runCli, { cli, tokenFile, cwd: dir, model: null }));
    expect(calls).toBe(1);
    expect(second.rateLimits?.limitId).toBe("antigravity");
  });

  it("cleans up the temporary HOME when the CLI fails and does not poison auth prompts", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    await writeFile(tokenFile, '{"token":{"refresh_token":"tok"}}', "utf8");

    let failedHome: string | undefined;
    const failingCli: AcpCliRunner = (_argv, options) => {
      failedHome = options.env?.HOME;
      return Effect.fail(new ProviderClientOperationError({ cause: new Error("timeout") }));
    };

    const cli = { executable: "/fake/antigravity", version: "1.5.20-fail" };
    const failed = await Effect.runPromiseExit(
      readAntigravityUsage(failingCli, { cli, tokenFile, cwd: dir, model: null, tryStartsMs: [0] }),
    );
    expect(Exit.isFailure(failed)).toBe(true);
    expect(failedHome).toBeTruthy();
    expect(existsSync(failedHome ?? "")).toBe(false);

    const authPromptCli: AcpCliRunner = () =>
      Effect.succeed("Authentication required. Please visit the URL to log in:");
    const prompted = await Effect.runPromise(
      readAntigravityUsage(authPromptCli, { cli, tokenFile, cwd: dir, model: null }),
    );
    expect(prompted.rateLimits).toBeNull();

    const recoveredCli: AcpCliRunner = () => Effect.succeed(SAMPLE_REPORT);
    const recovered = await Effect.runPromise(
      readAntigravityUsage(recoveredCli, { cli, tokenFile, cwd: dir, model: null }),
    );
    expect(recovered.rateLimits?.limitId).toBe("antigravity");
  });

  it("asks again in a new process while Google hangs, and stops the process that hangs", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    await writeFile(tokenFile, '{"token":{"refresh_token":"tok"}}', "utf8");
    const homes: string[] = [];
    let stopped = 0;
    const slowCli: AcpCliRunner = (_argv, options) =>
      Effect.suspend(() => {
        homes.push(options.env?.HOME ?? "");
        if (homes.length === 1)
          return Effect.never.pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                stopped += 1;
              }),
            ),
          );
        if (homes.length === 2)
          return Effect.fail(new ProviderClientOperationError({ cause: new Error("503 from Google") }));
        return Effect.succeed(SAMPLE_REPORT);
      });

    const read = await Effect.runPromise(
      readAntigravityUsage(slowCli, {
        cli: { executable: "/fake/antigravity", version: "1.6.3-slow" },
        tokenFile,
        cwd: dir,
        model: null,
        tryStartsMs: [0, 20, 40],
      }),
    );

    expect(read.rateLimits?.limitId).toBe("antigravity");
    expect(new Set(homes).size).toBe(3);
    expect(stopped).toBe(1);
    expect(homes.filter((home) => existsSync(home))).toEqual([]);
  });

  it("keeps asking a CLI that has the usage command after an answer with no report", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    await writeFile(tokenFile, '{"token":{"refresh_token":"tok"}}', "utf8");
    const read = (version: string, answer: string) =>
      Effect.runPromiseExit(
        readAntigravityUsage(() => Effect.succeed(answer), {
          cli: { executable: "/fake/antigravity", version },
          tokenFile,
          cwd: dir,
          model: null,
          tryStartsMs: [0],
        }),
      );
    const limitOf = (exit: Awaited<ReturnType<typeof read>>) =>
      Exit.isSuccess(exit) ? (exit.value.rateLimits?.limitId ?? null) : "failed";

    expect(limitOf(await read("1.6.3", '{"status":"ERROR","error":"unavailable"}'))).toBe("failed");
    expect(limitOf(await read("1.6.3", SAMPLE_REPORT))).toBe("antigravity");
    expect(limitOf(await read("1.5.4", "Unknown command: /usage"))).toBeNull();
    expect(limitOf(await read("1.5.4", SAMPLE_REPORT))).toBeNull();
  });

  it("blocks browser launches in the background usage poll and opens nothing when sign-in is needed", async () => {
    const dir = await makeTempDir();
    const tokenFile = join(dir, "antigravity-oauth-token");
    await writeFile(tokenFile, '{"token":{"refresh_token":"stale"}}', "utf8");
    let env: Readonly<Record<string, string | undefined>> | undefined;
    let shimOpener = "";
    const authPromptCli: AcpCliRunner = (_argv, options) =>
      Effect.promise(async () => {
        env = options.env;
        const opener = (options.env?.PATH ?? "").split(":")[0] ?? "";
        shimOpener = await readFile(join(opener, "open"), "utf8");
        return "Authentication required. Sign in to Antigravity in your browser.";
      });

    const cli = { executable: "/fake/antigravity", version: "1.5.20-no-browser", launchPath: "/fake/bin" };
    const result = await Effect.runPromise(
      readAntigravityUsage(authPromptCli, { cli, tokenFile, cwd: dir, model: null }),
    );

    expect(result.rateLimits).toBeNull();
    expect(env?.SSH_CONNECTION).toBe(NO_BROWSER_SSH_CONNECTION);
    expect(env?.NO_OPEN_BROWSER).toBe("1");
    if (process.platform !== "win32") {
      expect(env?.BROWSER).toBe("/usr/bin/false");
      expect(env?.PATH?.split(":").at(-1)).toBe("/fake/bin");
      expect(shimOpener).toBe("#!/bin/sh\nexit 0\n");
    }
  });
});
