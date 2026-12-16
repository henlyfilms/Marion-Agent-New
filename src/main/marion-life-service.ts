import { randomUUID } from "node:crypto";
import {
  type AddComposioServerInput,
  COMPOSIO_MCP_SERVER_NAME,
  composioServerConfig,
  isComposioUrl,
  MARION_LIFE_ENDPOINT,
  MARION_LIFE_MCP_SERVER_ID,
  type MarionLifeState,
  type MarionLifeTestResult,
  type McpServerConfig,
  marionLifeServerConfig,
  type SetMarionLifeOptionsInput,
} from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { Effect, Result, Schema } from "effect";
import type { DeletingAgentSnapshot } from "../backend/agent-service";
import { type MarionLifeClient, redactMarionLifeKey } from "./marion-life-client";
import {
  drainOutbox,
  enqueueRow,
  type MarionLifeOutboxStore,
  OUTBOX_LIMITS,
  OutboxBreaker,
  outboxStatus,
} from "./marion-life-outbox";
import {
  type DeletedBy,
  deletedArchiveParts,
  heartbeatPayload,
  MARION_LIFE_HEARTBEAT_INTERVAL_MS,
  type MarionLifeHeartbeatReceiver,
  type SessionRecord,
  type SessionRecordInput,
  sessionRecord,
} from "./marion-life-records";
import { PreferenceStore } from "./preference-file";
export const MARION_LIFE_SETTINGS_FILE = "marion-life-settings-v1.json";
export const MARION_LIFE_KEY_FILE = "marion-life-key.json";

const DRAIN_INTERVAL_MS = 60_000;
const DELETION_DEDUP_MS = 10 * 60_000;

const logger = createMarionLogger("marion-life");

export interface MarionLifeSettings {
  outboxEnabled: boolean;
  heartbeatEnabled: boolean;
  keyVersion: string;
}

const DEFAULT_MARION_LIFE_SETTINGS: MarionLifeSettings = {
  outboxEnabled: false,
  heartbeatEnabled: false,
  keyVersion: "",
};

function decodeMarionLifeSettings(parsed: unknown): MarionLifeSettings | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1) return null;
  return {
    outboxEnabled: isBoolean(parsed.outboxEnabled) ? parsed.outboxEnabled : false,
    heartbeatEnabled: isBoolean(parsed.heartbeatEnabled) ? parsed.heartbeatEnabled : false,
    keyVersion: isString(parsed.keyVersion) ? parsed.keyVersion : "",
  };
}

export function marionLifeSettingsStore(path: string): PreferenceStore<MarionLifeSettings> {
  return new PreferenceStore({ path, defaultValue: DEFAULT_MARION_LIFE_SETTINGS, decode: decodeMarionLifeSettings });
}

interface MarionLifeKeySource {
  get(): string | null;
  set(key: string | null): Effect.Effect<void, { readonly cause: unknown }>;
}

interface MarionLifeMcpServers {
  listMcpServers(): McpServerConfig[];
  saveMcpServerPreset(config: McpServerConfig): Effect.Effect<McpServerConfig[], { readonly cause: unknown }>;
  saveMcpServer(input: { config: McpServerConfig }): Effect.Effect<McpServerConfig[], { readonly cause: unknown }>;
}

export interface MarionLifeServiceOptions {
  key: MarionLifeKeySource;
  settings: PreferenceStore<MarionLifeSettings>;
  outbox: MarionLifeOutboxStore;
  client: MarionLifeClient;
  servers: MarionLifeMcpServers;
  heartbeat: MarionLifeHeartbeatReceiver;
  counts: () => { appVersion: string; agents: number; workingAgents: number };
  changed: (state: MarionLifeState) => void;
  now?: () => number;
}

class MarionLifeFailed extends Schema.TaggedError<MarionLifeFailed>()("MarionLifeFailed", {
  cause: Schema.Defect(),
}) {}

function refused(message: string): MarionLifeFailed {
  return new MarionLifeFailed({ cause: new Error(message) });
}

function marionLifeKeyError(key: string): string | null {
  if (key.length === 0) return sourceText("error.connector.marionLifeKeyEmpty");
  if (key.length > 512 || /\s/u.test(key) || !/^[\x21-\x7e]+$/u.test(key))
    return sourceText("error.connector.marionLifeKeyInvalid");
  return null;
}

export class MarionLifeService {
  readonly #options: MarionLifeServiceOptions;
  readonly #now: () => number;
  #drainTimer: NodeJS.Timeout | null = null;
  #heartbeatTimer: NodeJS.Timeout | null = null;
  #draining = false;
  readonly #breaker = new OutboxBreaker();

  constructor(options: MarionLifeServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  start(): void {
    this.#drainTimer = setInterval(() => void Effect.runPromise(this.#drain(false)), DRAIN_INTERVAL_MS);
    this.#drainTimer.unref?.();
    this.#heartbeatTimer = setInterval(
      () => void Effect.runPromise(this.#sendHeartbeat()),
      MARION_LIFE_HEARTBEAT_INTERVAL_MS,
    );
    this.#heartbeatTimer.unref?.();
  }

  dispose(): void {
    if (this.#drainTimer) clearInterval(this.#drainTimer);
    if (this.#heartbeatTimer) clearInterval(this.#heartbeatTimer);
    this.#drainTimer = null;
    this.#heartbeatTimer = null;
  }

  #row(): McpServerConfig | undefined {
    return this.#options.servers.listMcpServers().find((config) => config.id === MARION_LIFE_MCP_SERVER_ID);
  }

  #linkOn(): boolean {
    return this.#options.key.get() !== null && this.#row()?.enabled === true;
  }

  #syncOn(): boolean {
    return this.#linkOn() && this.#options.settings.get().outboxEnabled;
  }

  state(): MarionLifeState {
    const settings = this.#options.settings.get();
    return {
      hasKey: this.#options.key.get() !== null,
      enabled: this.#linkOn(),
      outboxEnabled: settings.outboxEnabled,
      heartbeatEnabled: settings.heartbeatEnabled && this.#options.heartbeat.available,
      heartbeatAvailable: this.#options.heartbeat.available,
      endpoint: MARION_LIFE_ENDPOINT,
      outbox: outboxStatus(this.#options.outbox.get()),
    };
  }

  #emit(): MarionLifeState {
    const state = this.state();
    this.#options.changed(state);
    return state;
  }

  readonly setKey = Effect.fn("MarionLife.setKey")(function* (this: MarionLifeService, raw: string | null) {
    const key = raw === null ? null : raw.trim();
    if (key !== null) {
      const error = marionLifeKeyError(key);
      if (error) return yield* Effect.fail(refused(error));
    }
    yield* this.#options.key
      .set(key)
      .pipe(Effect.mapError(() => refused(sourceText("error.app.secretStorageUnavailable"))));
    const keyVersion = key === null ? "" : randomUUID();
    yield* this.#options.settings
      .update((current) => ({ ...current, keyVersion }))
      .pipe(Effect.mapError(() => refused(sourceText("error.connector.marionLifeSaveFailed"))));
    const enabled = key !== null && (this.#row()?.enabled ?? true);
    yield* this.#options.servers
      .saveMcpServerPreset(marionLifeServerConfig(enabled, keyVersion))
      .pipe(Effect.mapError(() => refused(sourceText("error.connector.marionLifeSaveFailed"))));
    return this.#emit();
  });

  readonly setOptions = Effect.fn("MarionLife.setOptions")(function* (
    this: MarionLifeService,
    input: SetMarionLifeOptionsInput,
  ) {
    if (input.heartbeatEnabled === true && !this.#options.heartbeat.available)
      return yield* Effect.fail(refused(sourceText("error.connector.marionLifeHeartbeatUnavailable")));
    if (input.enabled !== undefined) {
      if (input.enabled && this.#options.key.get() === null)
        return yield* Effect.fail(refused(sourceText("error.connector.marionLifeKeyMissing")));
      const keyVersion = this.#options.settings.get().keyVersion;
      yield* this.#options.servers
        .saveMcpServerPreset(marionLifeServerConfig(input.enabled, keyVersion))
        .pipe(Effect.mapError(() => refused(sourceText("error.connector.marionLifeSaveFailed"))));
    }
    if (input.outboxEnabled !== undefined || input.heartbeatEnabled !== undefined)
      yield* this.#options.settings
        .update((current) => ({
          ...current,
          ...(input.outboxEnabled === undefined ? {} : { outboxEnabled: input.outboxEnabled }),
          ...(input.heartbeatEnabled === undefined ? {} : { heartbeatEnabled: input.heartbeatEnabled }),
        }))
        .pipe(Effect.mapError(() => refused(sourceText("error.connector.marionLifeSaveFailed"))));
    return this.#emit();
  });

  readonly test = Effect.fn("MarionLife.test")(function* (this: MarionLifeService) {
    const key = this.#options.key.get();
    if (key === null) return { ok: false, toolCount: 0, error: sourceText("error.connector.marionLifeKeyMissing") };
    const tools = yield* Effect.result(this.#options.client.listTools(key));
    const result: MarionLifeTestResult = Result.isSuccess(tools)
      ? { ok: true, toolCount: tools.success.length, error: null }
      : { ok: false, toolCount: 0, error: redactMarionLifeKey(tools.failure.message, key) };
    return result;
  });

  readonly syncNow = Effect.fn("MarionLife.syncNow")(function* (this: MarionLifeService) {
    yield* this.#drain(true);
    return this.state();
  });

  readonly addComposio = Effect.fn("MarionLife.addComposio")(function* (
    this: MarionLifeService,
    input: AddComposioServerInput,
  ) {
    if (!isComposioUrl(input.url)) return yield* Effect.fail(refused(sourceText("error.connector.composioUrlInvalid")));
    const existing = this.#options.servers.listMcpServers().find((config) => config.name === COMPOSIO_MCP_SERVER_NAME);
    yield* this.#options.servers
      .saveMcpServer({ config: composioServerConfig(input, existing?.id ?? "") })
      .pipe(Effect.mapError(() => refused(sourceText("error.connector.composioSaveFailed"))));
  });

  readonly recordSession = Effect.fn("MarionLife.recordSession")(function* (
    this: MarionLifeService,
    input: SessionRecordInput,
  ) {
    if (!this.#syncOn()) return;
    const id = `session:${input.id}`;
    const previousRow = this.#options.outbox.get().rows.find((row) => row.id === id);
    const previous = isSessionRecord(previousRow?.payload) ? previousRow.payload : null;
    const record = sessionRecord(input, previous);
    yield* this.#options.outbox
      .update((state) => enqueueRow(state, { id, kind: "session", payload: record }, this.#now()))
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not queue a session for Marion Life.", { error: failure.cause })),
        ),
      );
    this.#emit();
  });

  readonly recordDeletedAgent = Effect.fn("MarionLife.recordDeletedAgent")(function* (
    this: MarionLifeService,
    snapshot: DeletingAgentSnapshot,
    deletedBy: DeletedBy,
  ) {
    if (!this.#syncOn()) return;
    const now = this.#now();
    const recent = this.#options.outbox
      .get()
      .rows.some(
        (row) =>
          row.kind === "deleted" &&
          row.id.startsWith(`deleted:${snapshot.agent.id}:`) &&
          now - row.createdAt < DELETION_DEDUP_MS,
      );
    if (recent) return;
    const { agent } = snapshot;
    const archive = deletedArchiveParts(
      {
        agentId: agent.id,
        deletedAt: now,
        deletedBy,
        name: agent.name,
        job: agent.title ?? "",
        description: agent.description ?? "",
        profile: { provider: agent.provider, model: agent.model, effort: agent.reasoningEffort },
        memories: snapshot.memories.map((memory) => ({
          id: memory.id,
          text: memory.text,
          createdAt: memory.createdAt,
        })),
        routines: snapshot.routines.map((routine) => ({
          id: routine.id,
          name: routine.name,
          instruction: routine.instruction,
          active: routine.active,
          timezone: routine.timezone,
        })),
        messages: snapshot.messages.flatMap((message) =>
          message.status === "completed" && message.author !== "system" && !message.mission && message.text
            ? [
                {
                  role: message.author === "user" ? ("user" as const) : ("assistant" as const),
                  name: message.author === "user" ? "You" : agent.name,
                  text: message.text,
                  at: message.createdAt,
                },
              ]
            : [],
        ),
      },
      OUTBOX_LIMITS.partBytes,
    );
    yield* this.#options.outbox
      .update((state) =>
        enqueueRow(
          state,
          {
            id: `deleted:${archive.archiveId}`,
            kind: "deleted",
            payload: { archive_id: archive.archiveId },
            parts: archive.parts,
          },
          now,
        ),
      )
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not queue a deleted agent for Marion Life.", { error: failure.cause })),
        ),
      );
    this.#emit();
  });

  readonly #drain = Effect.fn("MarionLife.drain")(function* (this: MarionLifeService, manual: boolean) {
    const key = this.#options.key.get();
    if (!key || !this.#syncOn() || this.#draining) return;
    this.#draining = true;
    try {
      const client = this.#options.client;
      const before = this.#options.outbox.get();
      const drained = yield* drainOutbox(
        before,
        (tool, args) => client.callTool(key, tool, args),
        this.#now(),
        manual,
        this.#breaker,
      );
      for (const { tool, count, reason } of drained.dropped)
        logger.warn("Marion Life refused data for good. Marion Agent dropped it and does not send it again.", {
          tool,
          count,
          reason,
        });
      if (!drained.changed) return;
      const dropped = new Set(
        before.rows.filter((row) => !drained.state.rows.some((done) => done.id === row.id)).map((row) => row.id),
      );
      yield* this.#options.outbox
        .update((current) => ({
          rows: current.rows.flatMap((row) => {
            const done = drained.state.rows.find(
              (candidate) =>
                candidate.id === row.id &&
                candidate.createdAt === row.createdAt &&
                candidate.updatedAt >= row.updatedAt,
            );
            if (done) return [done];
            const original = before.rows.find((candidate) => candidate.id === row.id);
            return dropped.has(row.id) && original?.updatedAt === row.updatedAt ? [] : [row];
          }),
          lastSentAt: drained.state.lastSentAt,
        }))
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() => logger.warn("Could not save the Marion Life outbox.", { error: failure.cause })),
          ),
        );
      this.#emit();
    } finally {
      this.#draining = false;
    }
  });

  readonly #sendHeartbeat = Effect.fn("MarionLife.heartbeat")(function* (this: MarionLifeService) {
    const key = this.#options.key.get();
    const receiver = this.#options.heartbeat;
    if (!key || !receiver.available || !this.#linkOn() || !this.#options.settings.get().heartbeatEnabled) return;
    const counts = this.#options.counts();
    const payload = heartbeatPayload(
      { ...counts, pendingOutbox: outboxStatus(this.#options.outbox.get()).pendingSessions },
      this.#now(),
    );
    yield* receiver.send(key, payload).pipe(Effect.ignore);
  });
}

function isSessionRecord(value: unknown): value is SessionRecord {
  return isDynamicRecord(value) && isString(value.id) && isString(value.started_at) && typeof value.calls === "number";
}
