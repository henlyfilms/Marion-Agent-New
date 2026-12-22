import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Duration, Effect, Schedule, Schema } from "effect";
import WebSocket from "ws";
import type { ClaudeMcpServer } from "../../backend/mcp-provider-shapes";
import { rawDataText } from "../ws-raw-data";
import type { MarionCodeConnection, MarionCodeUnavailable } from "./marion-code-service";
import {
  decodeCreatedProject,
  decodeLaunch,
  decodeProjects,
  decodeRpcFrames,
  decodeStreamItem,
  decodeTranscriptItems,
  decodeUnusedOptions,
  httpFailureText,
  MARION_CODE_PROTOCOL_HEADER,
  MARION_CODE_PROTOCOL_VERSION,
  type MarionCodeLaunchResult,
  type MarionCodeRpcExit,
  type MarionCodeRuntimeMode,
  type MarionCodeStreamItem,
  type MarionCodeTurnItem,
  type MarionCodeUnusedOptions,
  rpcFailureText,
} from "./marion-code-wire";

const logger = createMarionLogger("marion-code-client");

const OPEN_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 120_000;
const HTTP_TIMEOUT_MS = 30_000;
const PING_INTERVAL_MS = 10_000;
const SILENCE_LIMIT_MS = 45_000;
const LOST_REQUEST_RETRIES = 8;
const LOST_REQUEST_WAIT_LIMIT = Duration.seconds(10);
const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000] as const;

export class MarionCodeRequestFailed extends Schema.TaggedError<MarionCodeRequestFailed>()("MarionCodeRequestFailed", {
  operation: Schema.String,
  detail: Schema.String,
  retryable: Schema.Boolean,
}) {
  override get message(): string {
    return `Marion Code could not ${this.operation}: ${this.detail}`;
  }
}

function failure(operation: string, error: unknown): MarionCodeRequestFailed {
  if (error instanceof MarionCodeRequestFailed) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new MarionCodeRequestFailed({ operation, detail, retryable: true });
}

interface StreamHandlers {
  values: (values: readonly unknown[]) => void;
  end: (error: MarionCodeRequestFailed | null) => void;
}

interface PendingCall {
  operation: string;
  resolve: (value: unknown) => void;
  reject: (error: MarionCodeRequestFailed) => void;
  timer: ReturnType<typeof setTimeout>;
}

class RpcSocket {
  readonly connection: MarionCodeConnection;
  readonly #socket: WebSocket;
  readonly #calls = new Map<string, PendingCall>();
  readonly #streams = new Map<string, StreamHandlers>();
  readonly #ping: ReturnType<typeof setInterval>;
  #nextId = 1;
  #lastFrameAt = Date.now();
  #open = true;

  private constructor(connection: MarionCodeConnection, socket: WebSocket) {
    this.connection = connection;
    this.#socket = socket;
    socket.on("message", (data) => this.#receive(rawDataText(data)));
    socket.on("close", () => this.#closed("The connection to Marion Code closed."));
    socket.on("error", (error) => this.#closed(`The connection to Marion Code failed: ${error.message}`));
    this.#ping = setInterval(() => {
      if (Date.now() - this.#lastFrameAt > SILENCE_LIMIT_MS) {
        this.#socket.terminate();
        this.#closed("Marion Code did not answer on its connection.");
        return;
      }
      this.#send({ _tag: "Ping" });
    }, PING_INTERVAL_MS);
    this.#ping.unref();
  }

  static open(connection: MarionCodeConnection): Promise<RpcSocket> {
    return new Promise((resolve, reject) => {
      const url = new URL("/ws", connection.baseUrl);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      url.searchParams.set("orchestrationProtocol", MARION_CODE_PROTOCOL_VERSION);
      const socket = new WebSocket(url, { headers: { authorization: `Bearer ${connection.token}` } });
      const refuse = (detail: string) => {
        clearTimeout(timer);
        socket.removeAllListeners();
        socket.on("error", () => undefined);
        socket.terminate();
        reject(new MarionCodeRequestFailed({ operation: "connect", detail, retryable: true }));
      };
      const timer = setTimeout(() => refuse("The connection timed out."), OPEN_TIMEOUT_MS);
      socket.once("open", () => {
        clearTimeout(timer);
        socket.removeAllListeners();
        resolve(new RpcSocket(connection, socket));
      });
      socket.once("error", (error) => refuse(error.message));
      socket.once("unexpected-response", (_request, response) => refuse(`HTTP ${response.statusCode ?? 0}`));
    });
  }

  get open(): boolean {
    return this.#open;
  }

  call(operation: string, tag: string, payload: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.#open) {
        reject(new MarionCodeRequestFailed({ operation, detail: "The connection is closed.", retryable: true }));
        return;
      }
      const id = String(this.#nextId++);
      const timer = setTimeout(() => {
        this.#calls.delete(id);
        reject(new MarionCodeRequestFailed({ operation, detail: "Marion Code did not answer.", retryable: false }));
      }, CALL_TIMEOUT_MS);
      this.#calls.set(id, { operation, resolve, reject, timer });
      this.#send({ _tag: "Request", id, tag, payload, headers: [] });
    });
  }

  stream(tag: string, payload: unknown, handlers: StreamHandlers): () => void {
    if (!this.#open) {
      handlers.end(
        new MarionCodeRequestFailed({ operation: tag, detail: "The connection is closed.", retryable: true }),
      );
      return () => undefined;
    }
    const id = String(this.#nextId++);
    this.#streams.set(id, handlers);
    this.#send({ _tag: "Request", id, tag, payload, headers: [] });
    return () => {
      if (!this.#streams.delete(id)) return;
      this.#send({ _tag: "Interrupt", requestId: id });
      handlers.end(null);
    };
  }

  close(): void {
    if (!this.#open) return;
    this.#socket.close();
    this.#closed("The connection to Marion Code closed.");
  }

  #send(message: unknown): void {
    if (!this.#open || this.#socket.readyState !== WebSocket.OPEN) return;
    this.#socket.send(JSON.stringify(message), (error) => {
      if (error) this.#closed(`Could not send to Marion Code: ${error.message}`);
    });
  }

  #receive(text: string): void {
    this.#lastFrameAt = Date.now();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      logger.warn("Marion Code sent a frame that is not JSON.", toLogValue(error));
      return;
    }
    for (const frame of decodeRpcFrames(parsed)) {
      if (frame._tag === "Pong") continue;
      if (frame._tag === "Defect" || frame._tag === "ClientProtocolError") {
        this.#socket.terminate();
        this.#closed("Marion Code reported a protocol error.");
        return;
      }
      const id = String(frame.requestId);
      if (frame._tag === "Chunk") {
        this.#send({ _tag: "Ack", requestId: id });
        try {
          this.#streams.get(id)?.values(frame.values);
        } catch (error) {
          logger.warn("Could not handle a Marion Code stream chunk.", toLogValue(error));
        }
        continue;
      }
      this.#exit(id, frame.exit);
    }
  }

  #exit(id: string, exit: MarionCodeRpcExit): void {
    const call = this.#calls.get(id);
    const stream = this.#streams.get(id);
    this.#calls.delete(id);
    this.#streams.delete(id);
    const detail = rpcFailureText(exit);
    if (call) {
      clearTimeout(call.timer);
      if (exit._tag === "Success") call.resolve(exit.value);
      else
        call.reject(new MarionCodeRequestFailed({ operation: call.operation, detail: detail ?? "", retryable: false }));
    }
    stream?.end(
      detail === null ? null : new MarionCodeRequestFailed({ operation: "subscribe", detail, retryable: false }),
    );
  }

  #closed(detail: string): void {
    if (!this.#open) return;
    this.#open = false;
    clearInterval(this.#ping);
    const calls = [...this.#calls.values()];
    const streams = [...this.#streams.values()];
    this.#calls.clear();
    this.#streams.clear();
    for (const call of calls) {
      clearTimeout(call.timer);
      call.reject(new MarionCodeRequestFailed({ operation: call.operation, detail, retryable: true }));
    }
    for (const stream of streams)
      stream.end(new MarionCodeRequestFailed({ operation: "subscribe", detail, retryable: true }));
  }
}

export interface MarionCodeModelSelection {
  instanceId: string;
  model: string;
  options?: readonly { id: string; value: string }[];
}

type MarionCodeWorkspaceStrategy = { type: "root" } | { type: "worktree"; baseRef: string; branch: string };

interface MarionCodeVariable {
  name: string;
  value: string;
  sensitive: boolean;
}

interface MarionCodeMcpServer {
  enabled: true;
  transport:
    | { type: "stdio"; command: string; args: readonly string[]; env: readonly MarionCodeVariable[] }
    | { type: "http"; url: string; headers: readonly MarionCodeVariable[] };
}

export interface MarionCodeHostOptions {
  mcpServers?: Readonly<Record<string, MarionCodeMcpServer>>;
  additionalDirectories?: readonly string[];
  compactionWindowTokens?: number;
}

export interface MarionCodeProviderInstance {
  driver: string;
  displayName: string;
  enabled: true;
  environment: readonly MarionCodeVariable[];
}

const SavedProviderInstances = Schema.Struct({
  providerInstances: Schema.Record(
    Schema.String,
    Schema.Struct({
      driver: Schema.String,
      displayName: Schema.optional(Schema.String),
      enabled: Schema.optional(Schema.Boolean),
    }),
  ),
});
export type MarionCodeSavedProviderInstances = (typeof SavedProviderInstances.Type)["providerInstances"];
const decodeSavedProviderInstances = Schema.decodeUnknownEffect(SavedProviderInstances);

const HOST_MCP_SERVER_LIMIT = 32;
const HOST_DIRECTORY_LIMIT = 16;
const HOST_MCP_NAME_LIMIT = 48;
const decodeLinks = Schema.decodeUnknownEffect(
  Schema.Record(Schema.String, Schema.Struct({ title: Schema.String, projectId: Schema.NullOr(Schema.String) })),
);
const decodeStatuses = Schema.decodeUnknownEffect(
  Schema.Struct({ runs: Schema.Array(Schema.Struct({ status: Schema.String })) }),
);
const IN_FOLDER_SCRIPT = 'cd "$0" && exec "$@"';

function mcpServerName(name: string, index: number, used: Set<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/gu, "-")
      .replace(/^[^a-z]+/u, "")
      .slice(0, HOST_MCP_NAME_LIMIT) || "server";
  let candidate = base;
  let number = index + 1;
  if (name !== base || used.has(base)) {
    do {
      const suffix = `-${number++}`;
      candidate = base.slice(0, HOST_MCP_NAME_LIMIT - suffix.length) + suffix;
    } while (used.has(candidate));
  }
  used.add(candidate);
  return candidate;
}

export function marionCodeVariables(values: Readonly<Record<string, string>>): MarionCodeVariable[] {
  return Object.entries(values).map(([name, value]) => ({ name, value, sensitive: true }));
}

export function marionCodeHostOptions(
  mcpServers: Readonly<Record<string, ClaudeMcpServer>>,
  additionalDirectories: readonly string[],
  compactionWindowTokens: number | null = null,
): MarionCodeHostOptions | undefined {
  const used = new Set(["marion-code", "marion-code-direct", ""]);
  const servers = Object.entries(mcpServers)
    .slice(0, HOST_MCP_SERVER_LIMIT)
    .map(([name, server], index): [string, MarionCodeMcpServer] => [
      mcpServerName(name, index, used),
      {
        enabled: true,
        transport:
          server.type === "stdio"
            ? {
                type: "stdio",
                ...(server.cwd
                  ? { command: "/bin/sh", args: ["-c", IN_FOLDER_SCRIPT, server.cwd, server.command, ...server.args] }
                  : { command: server.command, args: server.args }),
                env: marionCodeVariables(server.env),
              }
            : { type: "http", url: server.url, headers: marionCodeVariables(server.headers) },
      },
    ]);
  const directories = [...new Set(additionalDirectories)].slice(0, HOST_DIRECTORY_LIMIT);
  if (servers.length === 0 && directories.length === 0 && compactionWindowTokens === null) return undefined;
  return {
    ...(servers.length > 0 ? { mcpServers: Object.fromEntries(servers) } : {}),
    ...(directories.length > 0 ? { additionalDirectories: directories } : {}),
    ...(compactionWindowTokens === null ? {} : { compactionWindowTokens }),
  };
}

export interface MarionCodeLaunchInput {
  projectId: string;
  title: string;
  messageId: string;
  text: string;
  modelSelection: MarionCodeModelSelection;
  runtimeMode: MarionCodeRuntimeMode;
  workspaceStrategy: MarionCodeWorkspaceStrategy;
  hostOptions?: MarionCodeHostOptions | undefined;
}

type MarionCodeDispatchMode =
  | { type: "start_immediately" }
  | { type: "queue_after_active" }
  | { type: "steer_active"; targetRunId: string };

export interface MarionCodeDispatchInput {
  threadId: string;
  messageId: string;
  text: string;
  dispatchMode: MarionCodeDispatchMode;
  modelSelection?: MarionCodeModelSelection | undefined;
  sender?: "host" | "owner" | undefined;
}

export interface MarionCodeRequestAnswer {
  decision: "accept" | "acceptForSession" | "decline" | "cancel";
}

type HostCommand =
  | {
      type: "message.dispatch";
      createdBy: "user" | "agent";
      creationSource: "web" | "server";
      threadId: string;
      messageId: string;
      text: string;
      attachments: readonly never[];
      dispatchMode: MarionCodeDispatchMode;
      modelSelection?: MarionCodeModelSelection;
    }
  | { type: "run.interrupt"; threadId: string; runId: string; reason: string }
  | { type: "queued-run.cancel"; threadId: string; runId: string }
  | { type: "queued-run.start"; threadId: string; runId: string }
  | { type: "thread.stop"; threadId: string; reason: string }
  | { type: "thread.runtime-mode.set"; threadId: string; runtimeMode: MarionCodeRuntimeMode }
  | {
      type: "runtime-request.respond";
      threadId: string;
      requestId: string;
      decision: MarionCodeRequestAnswer["decision"];
    };

export interface MarionCodeThreadListener {
  item(item: MarionCodeStreamItem): void;
  connection?(state: "connected" | "lost", detail?: string): void;
  ended?(detail: string): void;
}

export interface MarionCodeThreadSubscription {
  close(): void;
}

export type MarionCodeConnectMode = "start" | "running";

export interface MarionCodeClientOptions {
  connect: (mode: MarionCodeConnectMode) => Effect.Effect<MarionCodeConnection | null, MarionCodeUnavailable>;
  reconnectDelaysMs?: readonly number[] | undefined;
}

export interface MarionCodeThreads {
  ensureProject(folder: string): Effect.Effect<string, MarionCodeRequestFailed>;
  threadExists(threadId: string): Effect.Effect<boolean, MarionCodeRequestFailed>;
  threadRunStatuses(threadId: string): Effect.Effect<readonly string[], MarionCodeRequestFailed>;
  launchThread(input: MarionCodeLaunchInput): Effect.Effect<MarionCodeLaunchResult, MarionCodeRequestFailed>;
  dispatchMessage(input: MarionCodeDispatchInput): Effect.Effect<void, MarionCodeRequestFailed>;
  interruptRun(threadId: string, runId: string, reason: string): Effect.Effect<void, MarionCodeRequestFailed>;
  cancelQueuedRun(threadId: string, runId: string): Effect.Effect<void, MarionCodeRequestFailed>;
  startQueuedRun(threadId: string, runId: string): Effect.Effect<void, MarionCodeRequestFailed>;
  stopThread(threadId: string, reason: string): Effect.Effect<void, MarionCodeRequestFailed>;
  setRuntimeMode(threadId: string, runtimeMode: MarionCodeRuntimeMode): Effect.Effect<void, MarionCodeRequestFailed>;
  setHostOptions(
    threadId: string,
    hostOptions: MarionCodeHostOptions,
  ): Effect.Effect<MarionCodeUnusedOptions, MarionCodeRequestFailed>;
  respondToRequest(
    threadId: string,
    requestId: string,
    answer: MarionCodeRequestAnswer,
  ): Effect.Effect<void, MarionCodeRequestFailed>;
  transcript(threadId: string): Effect.Effect<readonly MarionCodeTurnItem[], MarionCodeRequestFailed>;
  subscribeThread(
    threadId: string,
    listener: MarionCodeThreadListener,
    mode?: MarionCodeConnectMode,
  ): MarionCodeThreadSubscription;
}

const LOST_REQUEST_RETRY = Schedule.exponential("500 millis").pipe(
  Schedule.modifyDelay(({ duration }) => Effect.succeed(Duration.min(duration, LOST_REQUEST_WAIT_LIMIT))),
);

function retryLost<A>(request: Effect.Effect<A, MarionCodeRequestFailed>): Effect.Effect<A, MarionCodeRequestFailed> {
  return request.pipe(
    Effect.retry({ schedule: LOST_REQUEST_RETRY, times: LOST_REQUEST_RETRIES, while: (failed) => failed.retryable }),
  );
}

export class MarionCodeClient implements MarionCodeThreads {
  readonly #connect: MarionCodeClientOptions["connect"];
  readonly #reconnectDelays: readonly number[];
  readonly #subscriptions = new Set<{ close: () => void }>();
  #socket: RpcSocket | null = null;
  #acquiring: Promise<void> = Promise.resolve();
  #requestGeneration = 0;
  #generation = 0;
  #latestConnection: MarionCodeConnection | null = null;
  #projects: Promise<unknown> = Promise.resolve();
  #disposed = false;

  constructor(options: MarionCodeClientOptions) {
    this.#connect = options.connect;
    this.#reconnectDelays = options.reconnectDelaysMs ?? RECONNECT_DELAYS_MS;
  }

  ensureProject(folder: string): Effect.Effect<string, MarionCodeRequestFailed> {
    const operation = "open the project";
    return retryLost(
      Effect.tryPromise({
        try: () => {
          const next = this.#projects.then(
            () => this.#ensureProject(folder),
            () => this.#ensureProject(folder),
          );
          this.#projects = next.catch(() => undefined);
          return next;
        },
        catch: (error) => failure(operation, error),
      }),
    );
  }

  setDefaultRuntimeMode(runtimeMode: MarionCodeRuntimeMode): Effect.Effect<void, MarionCodeRequestFailed> {
    return Effect.asVoid(
      this.#call("set the default access mode", "server.setHostDefaultRuntimeMode", { runtimeMode }, "running"),
    );
  }

  upsertProviderInstance(
    instanceId: string,
    instance: MarionCodeProviderInstance,
  ): Effect.Effect<void, MarionCodeRequestFailed> {
    return retryLost(
      this.#call("save the provider account", "server.updateSettings", {
        patch: {},
        providerInstanceMutation: { operation: "upsert", instanceId, instance },
      }),
    ).pipe(Effect.asVoid);
  }

  removeProviderInstance(instanceId: string): Effect.Effect<void, MarionCodeRequestFailed> {
    return retryLost(
      this.#call("remove the provider account", "server.updateSettings", {
        patch: {},
        providerInstanceMutation: { operation: "remove", instanceId },
      }),
    ).pipe(Effect.asVoid);
  }

  providerInstances(): Effect.Effect<MarionCodeSavedProviderInstances, MarionCodeRequestFailed> {
    const operation = "read the provider settings";
    return this.#call(operation, "server.getSettings", {}, "running").pipe(
      Effect.flatMap(decodeSavedProviderInstances),
      Effect.map((settings) => settings.providerInstances),
      Effect.mapError((error) =>
        error instanceof MarionCodeRequestFailed
          ? error
          : new MarionCodeRequestFailed({
              operation,
              detail: "The answer has no provider settings.",
              retryable: false,
            }),
      ),
    );
  }

  setProviderEnabled(driver: string, enabled: boolean): Effect.Effect<void, MarionCodeRequestFailed> {
    return Effect.asVoid(
      this.#call("switch a provider", "server.setHostProviderDriverEnabled", { driver, enabled }, "running"),
    );
  }

  threadExists(threadId: string): Effect.Effect<boolean, MarionCodeRequestFailed> {
    return this.existingThreads([threadId]).pipe(Effect.map((existing) => existing.has(threadId)));
  }

  existingThreads(
    threadIds: readonly string[],
    mode: MarionCodeConnectMode = "start",
  ): Effect.Effect<ReadonlySet<string>, MarionCodeRequestFailed> {
    const operation = "read the thread";
    return retryLost(this.#call(operation, "orchestration.getThreadLinkMetadata", { threadIds }, mode)).pipe(
      Effect.flatMap(decodeLinks),
      Effect.map((links) => new Set(Object.keys(links))),
      Effect.mapError((error) =>
        error instanceof MarionCodeRequestFailed
          ? error
          : new MarionCodeRequestFailed({ operation, detail: "The answer has no thread metadata.", retryable: false }),
      ),
    );
  }

  usageSummary(
    input: { sinceDay: string; untilDay: string; timeZone: string },
    mode: MarionCodeConnectMode,
  ): Effect.Effect<unknown, MarionCodeRequestFailed> {
    return this.#call("read the usage", "server.getUsageSummary", { ...input, maxStaleMs: 60_000 }, mode);
  }

  threadRunStatuses(threadId: string): Effect.Effect<readonly string[], MarionCodeRequestFailed> {
    const operation = "read run states";
    return this.#call(operation, "orchestration.getThreadProjection", { threadId, fields: ["runs"] }, "running").pipe(
      Effect.flatMap(decodeStatuses),
      Effect.map(({ runs }) => runs.map((run) => run.status)),
      Effect.mapError((error) =>
        error instanceof MarionCodeRequestFailed
          ? error
          : new MarionCodeRequestFailed({ operation, detail: "The answer has no run states.", retryable: false }),
      ),
    );
  }

  launchThread(input: MarionCodeLaunchInput): Effect.Effect<MarionCodeLaunchResult, MarionCodeRequestFailed> {
    const operation = "start the thread";
    const commandId = randomUUID();
    const launch = this.#call(operation, "orchestration.launchThread", {
      commandId,
      projectId: input.projectId,
      title: input.title,
      creationSource: "server",
      generateTitle: false,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: "default",
      workspaceStrategy: input.workspaceStrategy,
      ...(input.hostOptions ? { hostOptions: input.hostOptions } : {}),
      initialMessage: { messageId: input.messageId, text: input.text, attachments: [] },
    });
    return retryLost(launch).pipe(
      Effect.flatMap((value) => {
        const launched = decodeLaunch(value);
        return launched
          ? Effect.succeed(launched)
          : Effect.fail(
              new MarionCodeRequestFailed({
                operation,
                detail: "The answer has no thread.",
                retryable: false,
              }),
            );
      }),
    );
  }

  dispatchMessage(input: MarionCodeDispatchInput): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("send the message", {
      type: "message.dispatch",
      createdBy: input.sender === "owner" ? "user" : "agent",
      creationSource: input.sender === "owner" ? "web" : "server",
      threadId: input.threadId,
      messageId: input.messageId,
      text: input.text,
      attachments: [],
      dispatchMode: input.dispatchMode,
      ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
    });
  }

  interruptRun(threadId: string, runId: string, reason: string): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("stop the run", { type: "run.interrupt", threadId, runId, reason });
  }

  cancelQueuedRun(threadId: string, runId: string): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("cancel the queued run", { type: "queued-run.cancel", threadId, runId });
  }

  startQueuedRun(threadId: string, runId: string): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("start the queued run", { type: "queued-run.start", threadId, runId });
  }

  stopThread(threadId: string, reason: string): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("stop the thread", { type: "thread.stop", threadId, reason });
  }

  setRuntimeMode(threadId: string, runtimeMode: MarionCodeRuntimeMode): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("set the access mode", { type: "thread.runtime-mode.set", threadId, runtimeMode });
  }

  setHostOptions(
    threadId: string,
    hostOptions: MarionCodeHostOptions,
  ): Effect.Effect<MarionCodeUnusedOptions, MarionCodeRequestFailed> {
    return retryLost(
      this.#call("set the tools and options of the thread", "orchestration.setThreadHostOptions", {
        threadId,
        hostOptions,
      }),
    ).pipe(Effect.map(decodeUnusedOptions));
  }

  respondToRequest(
    threadId: string,
    requestId: string,
    answer: MarionCodeRequestAnswer,
  ): Effect.Effect<void, MarionCodeRequestFailed> {
    return this.#command("answer the request", { type: "runtime-request.respond", threadId, requestId, ...answer });
  }

  transcript(threadId: string): Effect.Effect<readonly MarionCodeTurnItem[], MarionCodeRequestFailed> {
    const operation = "read the thread";
    return Effect.tryPromise({
      try: async () => {
        const path = `/api/orchestration/threads/${encodeURIComponent(threadId)}/transcript`;
        const response = await this.#http(operation, path);
        if (!response.ok) throw await this.#refused(operation, response);
        const items = decodeTranscriptItems(await response.json());
        if (!items)
          throw new MarionCodeRequestFailed({ operation, detail: "The answer is not a transcript.", retryable: false });
        return items;
      },
      catch: (error) => failure(operation, error),
    });
  }

  subscribeThread(
    threadId: string,
    listener: MarionCodeThreadListener,
    mode: MarionCodeConnectMode = "start",
  ): MarionCodeThreadSubscription {
    let closed = false;
    let cancel: (() => void) | undefined;
    const subscription = {
      close: () => {
        if (closed) return;
        closed = true;
        this.#subscriptions.delete(subscription);
        cancel?.();
        cancel = undefined;
      },
    };
    this.#subscriptions.add(subscription);
    const notify = (run: () => void) => {
      try {
        run();
      } catch (error) {
        logger.warn("A Marion Code thread listener failed.", toLogValue(error));
      }
    };
    const follow = async () => {
      let attempt = 0;
      while (!closed) {
        try {
          const socket = await this.#acquire(mode);
          if (closed) return;
          await new Promise<void>((resolve, reject) => {
            let connected = false;
            cancel = socket.stream(
              "orchestration.subscribeThread",
              {
                threadId,
                acceptTextDeltas: true,
                acceptBoundedSnapshot: true,
                acceptCompactItemBodies: true,
                acceptPrunedOffWindowMessages: true,
              },
              {
                values: (values) => {
                  if (closed) return;
                  attempt = 0;
                  if (!connected) {
                    connected = true;
                    notify(() => listener.connection?.("connected"));
                  }
                  for (const value of values) {
                    if (closed) return;
                    const item = decodeStreamItem(value);
                    if (item) notify(() => listener.item(item));
                  }
                },
                end: (error) => (error ? reject(error) : resolve()),
              },
            );
            if (closed) cancel();
          });
          if (closed) return;
          notify(() => listener.connection?.("lost", "Marion Code ended the thread stream."));
        } catch (error) {
          if (closed) return;
          const failed = failure("subscribe", error);
          if (!failed.retryable) {
            subscription.close();
            notify(() => listener.ended?.(failed.detail));
            return;
          }
          notify(() => listener.connection?.("lost", failed.detail));
        }
        if (closed) return;
        const wait = this.#reconnectDelays[Math.min(attempt, this.#reconnectDelays.length - 1)] ?? 1_000;
        attempt += 1;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, wait);
          timer.unref();
          cancel = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        cancel = undefined;
      }
    };
    void follow();
    return subscription;
  }

  dispose(): void {
    this.#disposed = true;
    for (const subscription of [...this.#subscriptions]) subscription.close();
    this.#socket?.close();
    this.#socket = null;
    this.#latestConnection = null;
  }

  async #ensureProject(folder: string): Promise<string> {
    const operation = "open the project";
    const find = async (): Promise<string | null> => {
      const response = await this.#http(operation, "/api/projects");
      if (!response.ok) throw await this.#refused(operation, response);
      const projects = decodeProjects(await response.json());
      if (!projects)
        throw new MarionCodeRequestFailed({ operation, detail: "The answer has no projects.", retryable: false });
      const live = projects.filter((project) => !project.deletedAt && project.workspaceRoot === folder);
      return (live.find((project) => !project.archivedAt) ?? live[0])?.id ?? null;
    };
    const existing = await find();
    if (existing) return existing;
    const created = await this.#http(operation, "/api/projects/mutate", {
      type: "project.create",
      commandId: randomUUID(),
      projectId: randomUUID(),
      title: basename(folder) || folder,
      workspaceRoot: folder,
      createWorkspaceRootIfMissing: false,
      defaultModelSelection: null,
    });
    if (created.ok) {
      const project = decodeCreatedProject(await created.json());
      if (project) return project.id;
      throw new MarionCodeRequestFailed({ operation, detail: "The answer has no project.", retryable: false });
    }
    const refused = await this.#refused(operation, created);
    const raced = await find();
    if (raced) return raced;
    throw refused;
  }

  async #connection(operation: string, mode: MarionCodeConnectMode): Promise<MarionCodeConnection> {
    if (this.#disposed)
      throw new MarionCodeRequestFailed({ operation, detail: "Marion Agent is stopping.", retryable: false });
    const connection = await Effect.runPromise(
      this.#connect(mode).pipe(
        Effect.mapError(
          ({ reason }) => new MarionCodeRequestFailed({ operation, detail: reason, retryable: mode === "running" }),
        ),
      ),
    );
    if (!connection)
      throw new MarionCodeRequestFailed({ operation, detail: "Marion Code is not running.", retryable: true });
    return connection;
  }

  async #http(operation: string, path: string, body?: unknown): Promise<Response> {
    const connection = await this.#connection(operation, "start");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try {
      return await fetch(`${connection.baseUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          authorization: `Bearer ${connection.token}`,
          [MARION_CODE_PROTOCOL_HEADER]: MARION_CODE_PROTOCOL_VERSION,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async #refused(operation: string, response: Response): Promise<MarionCodeRequestFailed> {
    return new MarionCodeRequestFailed({
      operation,
      detail: httpFailureText(response.status, await response.json().catch(() => null)),
      retryable: response.status >= 500,
    });
  }

  async #acquire(mode: MarionCodeConnectMode): Promise<RpcSocket> {
    const requested = ++this.#requestGeneration;
    const connection = await this.#connection("connect", mode);
    const generation = connection.generation ?? requested;
    const next = this.#acquiring.then(async () => {
      if (this.#disposed)
        throw new MarionCodeRequestFailed({
          operation: "connect",
          detail: "Marion Agent is stopping.",
          retryable: false,
        });
      if (generation >= this.#generation) {
        this.#generation = generation;
        this.#latestConnection = connection;
      }
      const latest = this.#latestConnection ?? connection;
      const current = this.#socket;
      if (current?.open && current.connection.baseUrl === latest.baseUrl && current.connection.token === latest.token)
        return current;
      const opened = await RpcSocket.open(latest);
      if (this.#disposed) {
        opened.close();
        throw new MarionCodeRequestFailed({
          operation: "connect",
          detail: "Marion Agent is stopping.",
          retryable: false,
        });
      }
      this.#socket = opened;
      current?.close();
      return opened;
    });
    this.#acquiring = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  #call(
    operation: string,
    tag: string,
    payload: unknown,
    mode: MarionCodeConnectMode = "start",
  ): Effect.Effect<unknown, MarionCodeRequestFailed> {
    return Effect.tryPromise({
      try: async () => (await this.#acquire(mode)).call(operation, tag, payload),
      catch: (error) => failure(operation, error),
    });
  }

  #command(operation: string, command: HostCommand): Effect.Effect<void, MarionCodeRequestFailed> {
    const request = this.#call(operation, "orchestration.dispatchCommand", { ...command, commandId: randomUUID() });
    return retryLost(request).pipe(Effect.asVoid);
  }
}
