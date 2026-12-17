import {
  OrchestrationV2ThreadHostLaunchOptions,
  type OrchestrationV2ThreadHostLaunchOptionName,
  type OrchestrationV2ThreadHostLaunchOptionsOutcome,
  type ProviderDriverKind,
  type ResolvedMcpServer,
  ThreadId,
} from "@marion-code/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  materializeThreadMcpServerSecrets,
  planThreadMcpServerSecrets,
  threadMcpServerSecretNames,
} from "../mcpServerSecrets.ts";

export class ThreadHostLaunchOptionsError extends Schema.TaggedError<ThreadHostLaunchOptionsError>()(
  "ThreadHostLaunchOptionsError",
  {
    threadId: ThreadId,
    operation: Schema.Literals(["read", "write", "remove"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not ${this.operation} the host launch options of thread ${this.threadId}.`;
  }
}

export const StoredThreadHostLaunchOptions = Schema.Struct({
  ...OrchestrationV2ThreadHostLaunchOptions.fields,
  sessionDirectory: Schema.optionalKey(Schema.String),
});

const OptionsJson = Schema.fromJsonString(StoredThreadHostLaunchOptions);
const encodeOptionsJson = Schema.encodeEffect(OptionsJson);
const decodeOptionsJson = Schema.decodeUnknownEffect(OptionsJson);
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export type StoredThreadHostLaunchOptions = typeof StoredThreadHostLaunchOptions.Type;
type HostOptions = StoredThreadHostLaunchOptions;

export class ThreadHostLaunchOptionsStore extends Context.Service<
  ThreadHostLaunchOptionsStore,
  {
    readonly set: (
      threadId: ThreadId,
      options: HostOptions,
    ) => Effect.Effect<void, ThreadHostLaunchOptionsError>;
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<HostOptions | undefined, ThreadHostLaunchOptionsError>;
    readonly remove: (threadId: ThreadId) => Effect.Effect<void, ThreadHostLaunchOptionsError>;
  }
>()("marion-code/orchestration-v2/ThreadHostLaunchOptions/ThreadHostLaunchOptionsStore") {}

export const isEmptyHostLaunchOptions = (options: HostOptions): boolean =>
  Object.keys(options.mcpServers ?? {}).length === 0 &&
  (options.additionalDirectories ?? []).length === 0 &&
  options.compactionWindowTokens === undefined &&
  options.sessionDirectory === undefined;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const secretStore = yield* ServerSecretStore.ServerSecretStore;

  const readStored = Effect.fn("ThreadHostLaunchOptionsStore.readStored")(function* (
    threadId: ThreadId,
  ) {
    const rows = yield* sql<{ readonly optionsJson: string }>`
      SELECT options_json AS "optionsJson"
      FROM thread_host_launch_options
      WHERE thread_id = ${threadId}
    `;
    const row = rows[0];
    return row === undefined ? undefined : yield* decodeOptionsJson(row.optionsJson);
  });

  const storedSecretNames = (threadId: ThreadId, options: HostOptions | undefined) =>
    options?.mcpServers === undefined
      ? []
      : threadMcpServerSecretNames(threadId, options.mcpServers);

  const removeSecrets = (names: ReadonlyArray<string>) =>
    Effect.forEach(names, (name) => secretStore.remove(name), { discard: true });

  const set: ThreadHostLaunchOptionsStore["Service"]["set"] = Effect.fn(
    "ThreadHostLaunchOptionsStore.set",
  )(
    function* (threadId, options) {
      const previous = yield* readStored(threadId);
      const previousNames = storedSecretNames(threadId, previous);
      if (isEmptyHostLaunchOptions(options)) {
        yield* sql`DELETE FROM thread_host_launch_options WHERE thread_id = ${threadId}`;
        yield* removeSecrets(previousNames);
        return;
      }
      const plan =
        options.mcpServers === undefined
          ? undefined
          : planThreadMcpServerSecrets(threadId, options.mcpServers);
      const previousSet = new Set(previousNames);
      const added = (plan?.writes ?? [])
        .map((write) => write.secretName)
        .filter((name) => !previousSet.has(name));
      yield* Effect.gen(function* () {
        for (const write of plan?.writes ?? []) {
          yield* secretStore.set(write.secretName, textEncoder.encode(write.value));
        }
        const stored: HostOptions = {
          ...options,
          ...(plan === undefined ? {} : { mcpServers: plan.servers }),
        };
        const json = yield* encodeOptionsJson(stored);
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO thread_host_launch_options (thread_id, options_json, updated_at)
          VALUES (${threadId}, ${json}, ${now})
          ON CONFLICT (thread_id)
          DO UPDATE SET options_json = excluded.options_json, updated_at = excluded.updated_at
        `;
      }).pipe(
        Effect.onError(() =>
          removeSecrets(added).pipe(
            Effect.catchCause((cause) =>
              Effect.logError(
                "Could not remove the secrets of host launch options that were not saved.",
                {
                  threadId,
                  cause,
                },
              ),
            ),
          ),
        ),
      );
      const kept = new Set(plan?.secretNames ?? []);
      yield* removeSecrets(previousNames.filter((name) => !kept.has(name)));
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new ThreadHostLaunchOptionsError({ threadId, operation: "write", cause }),
        ),
      ),
  );

  const get: ThreadHostLaunchOptionsStore["Service"]["get"] = Effect.fn(
    "ThreadHostLaunchOptionsStore.get",
  )(
    function* (threadId) {
      const stored = yield* readStored(threadId);
      if (stored?.mcpServers === undefined) return stored;
      const secrets = new Map<string, string>();
      for (const name of threadMcpServerSecretNames(threadId, stored.mcpServers)) {
        const value = yield* secretStore.get(name);
        if (Option.isSome(value)) secrets.set(name, textDecoder.decode(value.value));
      }
      return {
        ...stored,
        mcpServers: materializeThreadMcpServerSecrets(threadId, stored.mcpServers, secrets),
      };
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new ThreadHostLaunchOptionsError({ threadId, operation: "read", cause }),
        ),
      ),
  );

  const remove: ThreadHostLaunchOptionsStore["Service"]["remove"] = Effect.fn(
    "ThreadHostLaunchOptionsStore.remove",
  )(
    function* (threadId) {
      const previous = yield* readStored(threadId);
      yield* sql`DELETE FROM thread_host_launch_options WHERE thread_id = ${threadId}`;
      yield* removeSecrets(storedSecretNames(threadId, previous));
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new ThreadHostLaunchOptionsError({ threadId, operation: "remove", cause }),
        ),
      ),
  );

  return ThreadHostLaunchOptionsStore.of({ set, get, remove });
});

export const layer = Layer.effect(ThreadHostLaunchOptionsStore, make);

const withSortedFields = (_key: string, value: unknown): unknown =>
  value === null || typeof value !== "object" || Array.isArray(value)
    ? value
    : Object.fromEntries(
        Object.entries(value)
          .filter(([name]) => name !== "valueRedacted")
          .toSorted(([left], [right]) => left.localeCompare(right)),
      );

export const hostLaunchOptionsFingerprint = (options: HostOptions | undefined): string =>
  JSON.stringify(
    [
      options?.mcpServers ?? {},
      options?.additionalDirectories ?? [],
      options?.compactionWindowTokens ?? null,
    ],
    withSortedFields,
  );

export const updateHostLaunchOptions = Effect.fn("ThreadHostLaunchOptions.update")(function* (
  store: ThreadHostLaunchOptionsStore["Service"],
  threadId: ThreadId,
  options: OrchestrationV2ThreadHostLaunchOptions,
) {
  const previous = yield* store.get(threadId);
  if (hostLaunchOptionsFingerprint(previous) === hostLaunchOptionsFingerprint(options)) return;
  yield* store.set(threadId, {
    ...options,
    ...(previous?.sessionDirectory === undefined
      ? {}
      : { sessionDirectory: previous.sessionDirectory }),
  });
});

export function hostMcpServers(options: HostOptions | undefined): ReadonlyArray<ResolvedMcpServer> {
  return Object.entries(options?.mcpServers ?? {})
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({
      name: name as ResolvedMcpServer["name"],
      transport: server.transport,
    }));
}

type OptionSupport =
  | { readonly applied: true }
  | { readonly applied: false; readonly reason: string };

const APPLIED: OptionSupport = { applied: true };
const notApplied = (reason: string): OptionSupport => ({ applied: false, reason });

const NO_COMPACTION_WINDOW = notApplied(
  "This provider has no setting for its compaction window, so Marion Code cannot set one.",
);

const DRIVER_SUPPORT: Readonly<
  Record<string, Readonly<Record<OrchestrationV2ThreadHostLaunchOptionName, OptionSupport>>>
> = {
  claudeAgent: {
    mcpServers: APPLIED,
    additionalDirectories: APPLIED,
    compactionWindowTokens: APPLIED,
  },
  codex: {
    mcpServers: APPLIED,
    additionalDirectories: APPLIED,
    compactionWindowTokens: APPLIED,
  },
  antigravity: {
    mcpServers: APPLIED,
    additionalDirectories: APPLIED,
    compactionWindowTokens: NO_COMPACTION_WINDOW,
  },
  opencode: {
    mcpServers: APPLIED,
    additionalDirectories: APPLIED,
    compactionWindowTokens: NO_COMPACTION_WINDOW,
  },
  ollama: {
    mcpServers: APPLIED,
    additionalDirectories: APPLIED,
    compactionWindowTokens: NO_COMPACTION_WINDOW,
  },
};

export function hostLaunchOptionSupport(
  driver: ProviderDriverKind,
  option: OrchestrationV2ThreadHostLaunchOptionName,
): OptionSupport {
  return (
    DRIVER_SUPPORT[driver]?.[option] ??
    notApplied(`The ${driver} provider does not take this per-thread input from Marion Code.`)
  );
}

export function planHostLaunchOptions(
  driver: ProviderDriverKind,
  options: HostOptions,
): OrchestrationV2ThreadHostLaunchOptionsOutcome {
  const sent: Array<OrchestrationV2ThreadHostLaunchOptionName> = [
    ...(options.mcpServers === undefined ? [] : (["mcpServers"] as const)),
    ...(options.additionalDirectories === undefined ? [] : (["additionalDirectories"] as const)),
    ...(options.compactionWindowTokens === undefined ? [] : (["compactionWindowTokens"] as const)),
  ];
  const applied: Array<OrchestrationV2ThreadHostLaunchOptionName> = [];
  const skipped: Array<{ option: OrchestrationV2ThreadHostLaunchOptionName; reason: string }> = [];
  for (const option of sent) {
    const support = hostLaunchOptionSupport(driver, option);
    if (support.applied) applied.push(option);
    else skipped.push({ option, reason: support.reason });
  }
  return { applied, notApplied: skipped };
}

export function hostLaunchOptionsForDriver(
  driver: ProviderDriverKind,
  options: HostOptions | undefined,
): HostOptions | undefined {
  if (options === undefined) return undefined;
  const uses = (option: OrchestrationV2ThreadHostLaunchOptionName) =>
    hostLaunchOptionSupport(driver, option).applied;
  return {
    ...(options.mcpServers !== undefined && uses("mcpServers")
      ? { mcpServers: options.mcpServers }
      : {}),
    ...(options.additionalDirectories !== undefined && uses("additionalDirectories")
      ? { additionalDirectories: options.additionalDirectories }
      : {}),
    ...(options.compactionWindowTokens !== undefined && uses("compactionWindowTokens")
      ? { compactionWindowTokens: options.compactionWindowTokens }
      : {}),
    ...(options.sessionDirectory === undefined || driver !== "claudeAgent"
      ? {}
      : { sessionDirectory: options.sessionDirectory }),
  };
}
