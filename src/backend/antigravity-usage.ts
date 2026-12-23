import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AccountUsageGroup,
  type AccountUsageWindow,
  bindingUsageWindow,
  usageQuotaForModel,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Option, Schema } from "effect";
import type { AcpCliRunner } from "./acp-client";
import { ANTIGRAVITY_TOKEN_FILE } from "./antigravity-token-import";
import { browserSuppressionEnv } from "./browser-launch-guard";
import { type AgentCliInfo, antigravityHasUsageCommand } from "./cli";
import { isMissingFileError } from "./file-errors";
import type { AccountRateLimitsReadResult } from "./protocol";
import { type ProviderClientOperationError, providerFailure } from "./provider-client-effects";

const logger = createMarionLogger("antigravity-usage");

const ANTIGRAVITY_USAGE_TIMEOUT_MS = 22_000;
const ANTIGRAVITY_USAGE_TRY_STARTS_MS: readonly number[] = [0, 3_000, 6_000, 10_000];
const ANTIGRAVITY_USAGE_ARGS = ["--mode", "plan", "--print", "/usage", "--output-format", "json"] as const;
const ANTIGRAVITY_CLI_APP_DATA = "antigravity-cli";
const AUTH_REQUIRED_OUTPUT = /authentication required|not authenticated|sign in to antigravity/iu;
const NAMED_WINDOW_MINS: Readonly<Record<string, number>> = {
  daily: 1_440,
  weekly: 10_080,
  monthly: 43_200,
};
const UNIT_MINS: Readonly<Record<string, number>> = { m: 1, h: 60, d: 1_440, w: 10_080 };
const WINDOW_SPAN = /^(\d{1,5})\s*([mhdw])$/u;
const GENERIC_GROUP_WORDS = new Set(["model", "models", "usage", "quota", "quotas", "limit", "limits"]);
const GEMINI_GROUP = /^gemini\b/iu;

const NO_USAGE: AccountRateLimitsReadResult = { rateLimits: null, rateLimitsByLimitId: null };

const cliWithoutUsageCommand = new Set<string>();

const UsageBucket = Schema.Struct({
  window: Schema.optional(Schema.NullOr(Schema.String)),
  remaining_fraction: Schema.Finite,
  reset_time: Schema.optional(Schema.NullOr(Schema.String)),
  disabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
});
const UsageGroup = Schema.Struct({
  name: Schema.optional(Schema.NullOr(Schema.String)),
  buckets: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
});
const UsageReport = Schema.Struct({
  command: Schema.Struct({
    data: Schema.Struct({ groups: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))) }),
  }),
});
const decodeUsageReport = Schema.decodeUnknownOption(Schema.fromJsonString(UsageReport));
const decodeUsageBucket = Schema.decodeUnknownOption(UsageBucket);
const decodeUsageGroup = Schema.decodeUnknownOption(UsageGroup);

export interface AntigravityUsageRequest {
  readonly cli: Pick<AgentCliInfo, "executable" | "version" | "launchPath">;
  readonly tokenFile: string;
  readonly cwd: string;
  readonly model: string | null;
  readonly tryStartsMs?: readonly number[];
}

type UsageAnswer =
  | { readonly kind: "report"; readonly groups: readonly unknown[] }
  | { readonly kind: "signed-out" }
  | { readonly kind: "no-usage-command" };

export const readAntigravityUsage = Effect.fn("Antigravity.readUsage")(function* (
  runCli: AcpCliRunner,
  request: AntigravityUsageRequest,
) {
  const cliKey = `${request.cli.executable}\u0000${request.cli.version}`;
  if (cliWithoutUsageCommand.has(cliKey)) return NO_USAGE;
  const token = yield* readTokenFile(request.tokenFile);
  if (token === null) return NO_USAGE;

  const tryStartsMs = request.tryStartsMs ?? ANTIGRAVITY_USAGE_TRY_STARTS_MS;
  const answer = yield* Effect.raceAll(
    tryStartsMs.map((startMs) =>
      askForUsage(runCli, request, token, ANTIGRAVITY_USAGE_TIMEOUT_MS - startMs).pipe(Effect.delay(startMs)),
    ),
  );
  switch (answer.kind) {
    case "report":
      return antigravityRateLimits(answer.groups, request.model);
    case "signed-out":
      logger.warn("Gemini asked to sign in before reporting plan usage. Marion Agent did not open a browser.");
      return NO_USAGE;
    case "no-usage-command":
      cliWithoutUsageCommand.add(cliKey);
      logger.warn("Gemini gave no plan usage report. Marion Agent stops asking this CLI version.", {
        version: request.cli.version,
      });
      return NO_USAGE;
  }
});

const askForUsage = Effect.fn("Antigravity.askForUsage")(function* (
  runCli: AcpCliRunner,
  request: AntigravityUsageRequest,
  token: string,
  timeoutMs: number,
): Effect.fn.Return<UsageAnswer, ProviderClientOperationError> {
  const output = yield* Effect.acquireUseRelease(
    stageUsageHome(token).pipe(Effect.mapError(providerFailure)),
    (tempHome) =>
      runCli(ANTIGRAVITY_USAGE_ARGS, {
        timeoutMs,
        cwd: request.cwd,
        env: {
          HOME: tempHome,
          USERPROFILE: tempHome,
          ...browserSuppressionEnv(request.cli.launchPath ?? process.env.PATH),
        },
      }),
    (tempHome) => Effect.promise(() => rm(tempHome, { recursive: true, force: true }).catch(() => undefined)),
  ).pipe(
    Effect.mapError((failure) => {
      logger.warn("Gemini did not give its plan usage.", usageFailureFields(failure.cause));
      return providerFailure(new Error("Gemini did not give its plan usage."));
    }),
  );
  const groups = usageReportGroups(output);
  if (Option.isSome(groups)) return { kind: "report", groups: groups.value };
  if (AUTH_REQUIRED_OUTPUT.test(output)) return { kind: "signed-out" };
  if (!antigravityHasUsageCommand(request.cli.version)) return { kind: "no-usage-command" };
  logger.warn("Gemini answered the plan usage request with no report.");
  return yield* Effect.fail(providerFailure(new Error("Gemini gave no plan usage report.")));
});

function readTokenFile(path: string): Effect.Effect<string | null> {
  return Effect.tryPromise(() => readFile(path, "utf8")).pipe(
    Effect.map((content) => (content.trim() ? content : null)),
    Effect.catch((error) => {
      const cause = isDynamicRecord(error) && "cause" in error ? error.cause : error;
      if (!isMissingFileError(cause)) {
        logger.warn("Marion Agent could not read the Gemini sign-in token for usage.", { cause: String(cause) });
      }
      return Effect.succeed(null);
    }),
  );
}

function stageUsageHome(token: string): Effect.Effect<string, unknown> {
  return Effect.tryPromise(async () => {
    const tempHome = await mkdtemp(join(tmpdir(), "marion-antigravity-usage-"));
    try {
      const cliDir = join(tempHome, ".gemini", ANTIGRAVITY_CLI_APP_DATA);
      await mkdir(cliDir, { recursive: true, mode: 0o700 });
      await writeFile(join(cliDir, ANTIGRAVITY_TOKEN_FILE), token, { mode: 0o600 });
      return tempHome;
    } catch (error) {
      await rm(tempHome, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  });
}

function usageFailureFields(cause: unknown): { timedOut: boolean; exitCode: number | string | null } {
  if (!isDynamicRecord(cause)) return { timedOut: false, exitCode: null };
  const code = cause.code;
  return {
    timedOut: cause.killed === true,
    exitCode: typeof code === "number" || typeof code === "string" ? code : null,
  };
}

function usageReportGroups(stdout: string): Option.Option<readonly unknown[]> {
  const candidates = [stdout.trim(), ...stdout.split(/\r?\n/u).reverse()].filter((line) => line.trim().startsWith("{"));
  for (const candidate of candidates) {
    const report = decodeUsageReport(candidate.trim());
    if (Option.isSome(report)) return Option.some(report.value.command.data.groups ?? []);
  }
  return Option.none();
}

function antigravityRateLimits(reportGroups: readonly unknown[], model: string | null): AccountRateLimitsReadResult {
  const groups = reportGroups.flatMap((value) => usageGroup(value) ?? []);
  const top =
    modelGroup(groups, model) ??
    mostConstrained(groups.filter((group) => GEMINI_GROUP.test(group.name))) ??
    mostConstrained(groups);
  if (groups.length === 0) return NO_USAGE;
  return {
    rateLimits: { limitId: "antigravity", primary: top?.primary ?? null, secondary: top?.secondary ?? null },
    groups,
    rateLimitsByLimitId: null,
  };
}

function usageGroup(value: unknown): AccountUsageGroup | null {
  const group = decodeUsageGroup(value);
  const name = Option.isSome(group) ? group.value.name?.trim() : undefined;
  if (Option.isNone(group) || !name) return null;
  const modelName = groupModelName(name);
  const models = modelName ? [modelName] : [];
  const buckets = group.value.buckets ?? [];
  const hasPlaceholder = buckets.some((value) => {
    const bucket = decodeUsageBucket(value);
    return Option.isSome(bucket) && bucket.value.disabled !== true && Date.parse(bucket.value.reset_time ?? "") === 0;
  });
  if (hasPlaceholder) return { name, models, primary: null, secondary: null };
  const windows = buckets
    .flatMap((bucket) => bucketWindow(bucket) ?? [])
    .sort(
      (left, right) =>
        (left.windowDurationMins ?? Number.POSITIVE_INFINITY) - (right.windowDurationMins ?? Number.POSITIVE_INFINITY),
    );
  const [primary, ...longer] = windows;
  if (!primary) return null;
  const secondary = longer.reduce<AccountUsageWindow | null>(
    (binding, window) => (binding ? bindingUsageWindow(binding, window) : window),
    null,
  );
  return { name, models, primary, secondary };
}

function bucketWindow(value: unknown): AccountUsageWindow | null {
  const bucket = decodeUsageBucket(value);
  if (Option.isNone(bucket) || bucket.value.disabled === true) return null;
  const reset = bucket.value.reset_time ? Date.parse(bucket.value.reset_time) : Number.NaN;
  return {
    usedPercent: Math.max(0, Math.min(100, (1 - bucket.value.remaining_fraction) * 100)),
    windowDurationMins: windowMins(bucket.value.window),
    resetsAt: Number.isFinite(reset) ? reset / 1_000 : null,
  };
}

function windowMins(window: string | null | undefined): number | null {
  const name = window?.trim().toLowerCase() ?? "";
  const named = NAMED_WINDOW_MINS[name];
  if (named !== undefined) return named;
  const span = WINDOW_SPAN.exec(name);
  const unit = span?.[2] ? UNIT_MINS[span[2]] : undefined;
  return span?.[1] && unit ? Number(span[1]) * unit : null;
}

function groupModelName(name: string): string {
  return name
    .toLowerCase()
    .split(/[^a-z0-9.]+/u)
    .filter((word) => word && !GENERIC_GROUP_WORDS.has(word))
    .join(" ");
}

function modelGroup(groups: readonly AccountUsageGroup[], model: string | null): AccountUsageGroup | null {
  if (!model) return null;
  const quota = usageQuotaForModel({ id: "antigravity", primary: null, secondary: null, groups: [...groups] }, model);
  return groups.find((group) => group === quota) ?? null;
}

function mostConstrained(groups: readonly AccountUsageGroup[]): AccountUsageGroup | null {
  let binding: { group: AccountUsageGroup; used: number } | null = null;
  for (const group of groups) {
    if (!group.primary && !group.secondary) continue;
    const used = Math.max(group.primary?.usedPercent ?? 0, group.secondary?.usedPercent ?? 0);
    if (!binding || used > binding.used) binding = { group, used };
  }
  return binding?.group ?? null;
}
