#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off globalFetch:off
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const serverDir = NodePath.resolve(import.meta.dirname, "..");
const mockAgentPath = NodePath.join(serverDir, "scripts", "acp-mock-agent.ts");
const reportPath = process.argv
  .find((argument) => argument.startsWith("--report="))
  ?.slice("--report=".length);
const REQUEST_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 120_000;
const PROVIDER_INSTANCE_ID = "antigravity";
const MOCK_MODEL = "gemini-test-low";
const FAILING_INSTANCE_ID = "antigravity-failing";

interface RpcExit {
  readonly _tag: "Success" | "Failure";
  readonly value?: unknown;
  readonly cause?: unknown;
}

interface PendingRequest {
  readonly method: string;
  readonly onChunk: (values: ReadonlyArray<unknown>) => void;
  readonly resolve: (exit: RpcExit) => void;
  readonly reject: (error: Error) => void;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected an object, got ${JSON.stringify(value)?.slice(0, 200)}`);
  }
  return Object.fromEntries(Object.entries(value));
}

function list(value: unknown): ReadonlyArray<unknown> {
  if (!Array.isArray(value)) throw new Error("Expected an array.");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw new Error(`Expected a string, got ${typeof value}.`);
  return value;
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = NodeNet.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === "string") {
          reject(new Error("No loopback port was assigned."));
          return;
        }
        resolve(address.port);
      });
    });
  });
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

class HostRpcClient {
  readonly #socket: WebSocket;
  readonly #pending = new Map<string, PendingRequest>();
  #nextId = 1;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => this.#receive(text(event.data)));
    socket.addEventListener("close", () => {
      for (const request of this.#pending.values()) {
        request.reject(new Error(`The socket closed before ${request.method} answered.`));
      }
      this.#pending.clear();
    });
  }

  static open(url: string, token: string, origin?: string): Promise<HostRpcClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, {
        headers: {
          authorization: `Bearer ${token}`,
          ...(origin === undefined ? {} : { origin }),
        },
      });
      socket.addEventListener("open", () => resolve(new HostRpcClient(socket)), { once: true });
      socket.addEventListener(
        "error",
        () => reject(new Error(`The WebSocket upgrade failed for ${url}.`)),
        { once: true },
      );
    });
  }

  #receive(frame: string): void {
    const message = record(JSON.parse(frame));
    if (message._tag === "Chunk") {
      const requestId = String(message.requestId);
      this.#pending.get(requestId)?.onChunk(list(message.values));
      this.#socket.send(JSON.stringify({ _tag: "Ack", requestId }));
      return;
    }
    if (message._tag === "Exit") {
      const requestId = String(message.requestId);
      const request = this.#pending.get(requestId);
      this.#pending.delete(requestId);
      const exit = record(message.exit);
      request?.resolve({
        _tag: exit._tag === "Success" ? "Success" : "Failure",
        value: exit.value,
        cause: exit.cause,
      });
      return;
    }
    if (message._tag === "Defect" || message._tag === "ClientProtocolError") {
      for (const request of this.#pending.values()) {
        request.reject(new Error(`The server answered ${frame.slice(0, 400)}`));
      }
      this.#pending.clear();
    }
  }

  #send(
    method: string,
    payload: unknown,
    onChunk: (values: ReadonlyArray<unknown>) => void,
  ): { readonly id: string; readonly exit: Promise<RpcExit> } {
    const id = String(this.#nextId++);
    const exit = new Promise<RpcExit>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method} did not answer in ${REQUEST_TIMEOUT_MS} ms.`));
      }, REQUEST_TIMEOUT_MS);
      this.#pending.set(id, {
        method,
        onChunk,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
    });
    this.#socket.send(JSON.stringify({ _tag: "Request", id, tag: method, payload, headers: [] }));
    return { id, exit };
  }

  async callExit(method: string, payload: unknown): Promise<RpcExit> {
    return await this.#send(method, payload, () => undefined).exit;
  }

  async call(method: string, payload: unknown): Promise<unknown> {
    const exit = await this.#send(method, payload, () => undefined).exit;
    if (exit._tag !== "Success") {
      throw new Error(`${method} failed: ${JSON.stringify(exit.cause).slice(0, 1200)}`);
    }
    return exit.value;
  }

  subscribe(
    method: string,
    payload: unknown,
    onItem: (item: Record<string, unknown>) => void,
  ): { readonly stop: () => Promise<string> } {
    const request = this.#send(method, payload, (values) => {
      for (const value of values) onItem(record(value));
    });
    const ended = request.exit.then(
      (exit) => `ended:${exit._tag}`,
      (error: unknown) => `closed:${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      stop: () => {
        this.#socket.send(JSON.stringify({ _tag: "Interrupt", requestId: request.id }));
        return ended;
      },
    };
  }

  close(): void {
    this.#socket.close();
  }
}

async function waitForServer(origin: string, child: NodeChildProcess.ChildProcess): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`The server exited with code ${child.exitCode}.`);
    const ready = await fetch(`${origin}/api/auth/session`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The server was not ready in ${READY_TIMEOUT_MS} ms.`);
}

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "interrupted", "cancelled"]);

async function waitForSettledRun(
  client: HostRpcClient,
  threadId: string,
  settledBefore: ReadonlySet<string>,
): Promise<{
  readonly run: Record<string, unknown>;
  readonly streamKinds: ReadonlyArray<string>;
  readonly eventTypes: ReadonlyArray<string>;
  readonly subscriptionEnd: string;
}> {
  const streamKinds: string[] = [];
  const eventTypes: string[] = [];
  let settledRun: Record<string, unknown> | undefined;
  let subscription: { readonly stop: () => Promise<string> } | undefined;
  const settled = new Promise<void>((resolve) => {
    const see = (run: Record<string, unknown>) => {
      if (TERMINAL_RUN_STATUSES.has(text(run.status)) && !settledBefore.has(text(run.id))) {
        settledRun = run;
        resolve();
      }
    };
    subscription = client.subscribe("orchestration.subscribeThread", { threadId }, (item) => {
      streamKinds.push(text(item.kind));
      if (item.kind === "snapshot") {
        for (const run of list(record(item.projection).runs)) see(record(run));
      }
      if (item.kind === "event") {
        const event = record(item.event);
        eventTypes.push(text(event.type));
        if (event.type === "run.updated") see(record(event.payload));
      }
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    settled,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`A run of ${threadId} did not settle in 90 s.`)),
        90_000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
  const subscriptionEnd = (await subscription?.stop()) ?? "not-subscribed";
  check(settledRun !== undefined, `No run of ${threadId} settled.`);
  return {
    run: settledRun,
    streamKinds: [...new Set(streamKinds)],
    eventTypes: [...new Set(eventTypes)],
    subscriptionEnd,
  };
}

async function errorTurnFailures(
  client: HostRpcClient,
  threadId: string,
): Promise<ReadonlyArray<Record<string, unknown>>> {
  const projection = record(
    await client.call("orchestration.getThreadProjection", { threadId, fields: ["turnItems"] }),
  );
  return list(projection.turnItems)
    .map(record)
    .filter((item) => item.type === "error")
    .map((item) => record(item.failure));
}

function failureText(exit: RpcExit): string {
  return JSON.stringify(exit.cause ?? exit.value ?? null);
}

function filesUnder(directory: string): ReadonlyArray<string> {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return filesUnder(entryPath);
    return entry.isFile() ? [entryPath] : [];
  });
}

function writeAgentWrapper(agentPath: string, environment: Readonly<Record<string, string>>) {
  NodeFS.writeFileSync(
    agentPath,
    [
      "#!/bin/sh",
      `if [ "$1" = "usage" ]; then echo 'Error: unexpected argument "usage".' >&2; exit 1; fi`,
      "export MARION_CODE_ACP_ANTIGRAVITY=1",
      "export MARION_CODE_ACP_AGENT_VERSION=1.5.12",
      ...Object.entries(environment).map(([name, value]) => `export ${name}=${shellQuote(value)}`),
      `exec ${shellQuote(process.execPath)} ${shellQuote(mockAgentPath)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
}

async function run(): Promise<Record<string, unknown>> {
  const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mc-host-launch-"));
  const baseDir = NodePath.join(scratch, "data");
  const workspaceRoot = NodePath.join(scratch, "workspace");
  const agentDir = NodePath.join(scratch, "agent");
  NodeFS.mkdirSync(baseDir);
  NodeFS.mkdirSync(workspaceRoot);
  NodeFS.mkdirSync(agentDir);
  NodeFS.writeFileSync(NodePath.join(workspaceRoot, "README.md"), "# Launch check\n");
  const extraDirectory = NodePath.join(scratch, "extra-directory");
  NodeFS.mkdirSync(extraDirectory);
  const requestLogPath = NodePath.join(agentDir, "requests.log");
  const agentPath = NodePath.join(agentDir, "agy");
  writeAgentWrapper(agentPath, {
    MARION_CODE_ACP_REQUEST_LOG_PATH: requestLogPath,
    MARION_CODE_ACP_SESSION_LIFECYCLE: "1",
  });
  const failingAgentDir = NodePath.join(agentDir, "failing");
  NodeFS.mkdirSync(failingAgentDir);
  const failingAgentPath = NodePath.join(failingAgentDir, "agy");
  writeAgentWrapper(failingAgentPath, { MARION_CODE_ACP_IDLE_ERROR: "details" });
  const mcpSecretValue = `host-check-secret-${NodeCrypto.randomBytes(12).toString("hex")}`;

  const port = await freePort();
  const token = NodeCrypto.randomBytes(32).toString("hex");
  const origin = `http://127.0.0.1:${port}`;
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      NodePath.join(serverDir, "src", "bin.ts"),
      "--mode",
      "web",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      baseDir,
      "--no-browser",
    ],
    {
      cwd: scratch,
      env: {
        ...process.env,
        HOME: scratch,
        MARION_CODE_EMBEDDED: "1",
        MARION_CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
        MARION_CODE_DEV_AUTH_TOKEN: token,
        MARION_CODE_DEFAULT_RUNTIME_MODE: "full-access",
        MARION_CODE_NO_BROWSER: "true",
        MARION_CODE_OTLP_TRACES_URL: "",
        MARION_CODE_OTLP_METRICS_URL: "",
        MARION_CODE_OTLP_LOGS_URL: "",
        MARION_CODE_TELEMETRY_ENABLED: "false",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let outputTail = "";
  const keepTail = (chunk: Buffer) => {
    outputTail = (outputTail + chunk.toString("utf8")).slice(-6000);
  };
  child.stdout.on("data", keepTail);
  child.stderr.on("data", keepTail);

  let client: HostRpcClient | undefined;
  try {
    await waitForServer(origin, child);

    const withOrigin = await fetch(`${origin}/api/marion-agent/observed-sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        origin: "https://example.com",
      },
      body: "{}",
    });
    check(
      withOrigin.status === 403,
      `Expected 403 for a browser origin, got ${withOrigin.status}.`,
    );

    const unauthenticated = await HostRpcClient.open(
      `ws://127.0.0.1:${port}/ws?orchestrationProtocol=2`,
      "0".repeat(64),
    ).then(
      (opened) => {
        opened.close();
        return "opened";
      },
      () => "refused",
    );
    check(unauthenticated === "refused", "A wrong token must not open the socket.");

    client = await HostRpcClient.open(`ws://127.0.0.1:${port}/ws?orchestrationProtocol=2`, token);

    const settings = record(await client.call("server.getSettings", {}));
    check(
      settings.defaultRuntimeMode === "full-access",
      `Expected the host default runtime mode, got ${String(settings.defaultRuntimeMode)}.`,
    );

    await client.call("server.updateSettings", {
      patch: {
        providerInstances: {
          [PROVIDER_INSTANCE_ID]: {
            driver: "antigravity",
            enabled: true,
            config: { binaryPath: agentPath },
          },
          [FAILING_INSTANCE_ID]: {
            driver: "antigravity",
            enabled: true,
            config: { binaryPath: failingAgentPath },
          },
        },
      },
    });

    const projectId = NodeCrypto.randomUUID();
    const project = record(
      await client.call("projects.mutate", {
        type: "project.create",
        commandId: `host-check:project:${NodeCrypto.randomUUID()}`,
        projectId,
        title: "Launch check",
        workspaceRoot,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      }),
    );
    check(project.id === projectId, "projects.mutate did not return the new project.");

    const threadId = `host-check:${NodeCrypto.randomUUID()}`;
    const launchInput = {
      commandId: `host-check:launch:${NodeCrypto.randomUUID()}`,
      creationSource: "server",
      threadId,
      projectId,
      title: "Builder: launch check",
      modelSelection: { instanceId: PROVIDER_INSTANCE_ID, model: MOCK_MODEL },
      runtimeMode: text(settings.defaultRuntimeMode),
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: {
        messageId: `host-check:message:${NodeCrypto.randomUUID()}`,
        text: "Say hello.",
        attachments: [],
      },
      hostOptions: {
        mcpServers: {
          "host-check-tools": {
            enabled: true,
            transport: {
              type: "stdio",
              command: process.execPath,
              args: ["-e", "setInterval(() => undefined, 1000)"],
              env: [{ name: "HOST_CHECK_TOKEN", value: mcpSecretValue, sensitive: true }],
            },
          },
        },
        additionalDirectories: [extraDirectory],
        compactionWindowTokens: 120_000,
      },
    };
    const launched = record(await client.call("orchestration.launchThread", launchInput));
    check(launched.threadId === threadId, "launchThread did not return the requested thread id.");
    check(launched.resumed === false, "launchThread must create a new thread.");

    const hostOptionsOutcome = record(launched.hostOptions);
    check(
      JSON.stringify(hostOptionsOutcome.applied) ===
        JSON.stringify(["mcpServers", "additionalDirectories"]),
      `Unexpected applied host options: ${JSON.stringify(hostOptionsOutcome)}`,
    );
    check(
      list(hostOptionsOutcome.notApplied).some(
        (entry) => record(entry).option === "compactionWindowTokens",
      ),
      "The launch result must report the compaction window as not applied for Antigravity.",
    );

    const firstSettle = await waitForSettledRun(client, threadId, new Set());
    const settledRun = firstSettle.run;
    const { streamKinds, eventTypes, subscriptionEnd } = firstSettle;

    const projection = record(
      await client.call("orchestration.getThreadProjection", {
        threadId,
        fields: ["messages", "runs", "turnItems"],
      }),
    );
    const turnItems = list(projection.turnItems).map((item) => {
      const entry = record(item);
      return {
        type: text(entry.type),
        ...(typeof entry.message === "string" ? { message: entry.message } : {}),
        ...(typeof entry.text === "string" ? { text: entry.text } : {}),
        ...(entry.type === "error" ? { failure: entry.failure } : {}),
      };
    });
    const messages = list(projection.messages).map((message) => {
      const entry = record(message);
      return { role: text(entry.role), text: text(entry.text) };
    });
    check(
      settledRun?.status === "completed",
      `Expected a completed run, got ${String(settledRun?.status)}: ${JSON.stringify(turnItems)}`,
    );
    check(
      messages.some((message) => message.role === "assistant" && message.text.length > 0),
      "The transcript does not hold the provider answer.",
    );
    const thread = record(projection.thread);
    check(thread.runtimeMode === "full-access", "The thread did not keep the launch runtime mode.");
    check(
      messages.some((message) => message.role === "user" && message.text === "Say hello."),
      "The transcript does not hold the launch message.",
    );

    const followUp = record(
      await client.call("orchestration.dispatchCommand", {
        type: "message.dispatch",
        commandId: `host-check:follow-up:${NodeCrypto.randomUUID()}`,
        threadId,
        messageId: `host-check:message:${NodeCrypto.randomUUID()}`,
        text: "Say hello again.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      }),
    );
    check(typeof followUp.sequence === "number", "dispatchCommand did not return a sequence.");
    const followUpSettle = await waitForSettledRun(
      client,
      threadId,
      new Set([text(settledRun.id)]),
    );
    check(
      followUpSettle.run.status === "completed",
      `Expected the follow-up run to complete, got ${String(followUpSettle.run.status)}.`,
    );

    const agentRequests = NodeFS.readFileSync(requestLogPath, "utf8")
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => record(JSON.parse(line)));
    const sessionRequests = agentRequests.filter(
      (request) =>
        request.method === "session/new" ||
        request.method === "session/load" ||
        request.method === "session/resume",
    );
    const sessionParams = sessionRequests.map((request) => JSON.stringify(request.params));
    check(sessionParams.length >= 1, "The agent received no session request.");
    check(
      sessionParams.every((params) => params.includes(extraDirectory)),
      `Every session request must carry the additional directory: ${sessionParams.join(" | ").slice(0, 1500)}`,
    );
    check(
      sessionParams.every((params) => params.includes("host-check-tools")),
      `Every session request must carry the host MCP server: ${sessionParams.join(" | ").slice(0, 1500)}`,
    );
    check(
      sessionParams.every((params) => params.includes(mcpSecretValue)),
      "The agent must receive the host MCP secret value.",
    );
    const plainSecretFiles = filesUnder(baseDir)
      .filter((file) => !file.split(NodePath.sep).includes("secrets"))
      .filter((file) => NodeFS.readFileSync(file).includes(mcpSecretValue));
    check(
      plainSecretFiles.length === 0,
      `The host MCP secret is stored in plain text: ${plainSecretFiles.join(", ")}`,
    );

    const browserClient = await HostRpcClient.open(
      `ws://127.0.0.1:${port}/ws?orchestrationProtocol=2`,
      token,
      origin,
    ).then(
      (opened) => opened,
      () => undefined,
    );
    let browserRefusals: Record<string, string> = { socket: "refused" };
    if (browserClient !== undefined) {
      try {
        const launchExit = await browserClient.callExit("orchestration.launchThread", {
          ...launchInput,
          commandId: `host-check:launch:${NodeCrypto.randomUUID()}`,
          threadId: `host-check:${NodeCrypto.randomUUID()}`,
        });
        const modeExit = await browserClient.callExit("server.setHostDefaultRuntimeMode", {
          runtimeMode: "approval-required",
        });
        const switchExit = await browserClient.callExit("server.setHostProviderDriverEnabled", {
          driver: "opencode",
          enabled: false,
        });
        check(
          launchExit._tag === "Failure" &&
            failureText(launchExit).includes(
              "Only the Marion Agent host may send host launch options.",
            ),
          `A browser session must not send host launch options: ${failureText(launchExit)}`,
        );
        check(
          modeExit._tag === "Failure" && failureText(modeExit).includes("not-host"),
          `A browser session must not change the default runtime mode: ${failureText(modeExit)}`,
        );
        check(
          switchExit._tag === "Failure" && failureText(switchExit).includes("not-host"),
          `A browser session must not switch provider drivers: ${failureText(switchExit)}`,
        );
        browserRefusals = {
          socket: "opened",
          launchThread: failureText(launchExit).slice(0, 300),
          setHostDefaultRuntimeMode: failureText(modeExit).slice(0, 300),
          setHostProviderDriverEnabled: failureText(switchExit).slice(0, 300),
        };
      } finally {
        browserClient.close();
      }
    }

    const failingThreadId = `host-check:${NodeCrypto.randomUUID()}`;
    await client.call("orchestration.launchThread", {
      ...launchInput,
      commandId: `host-check:launch:${NodeCrypto.randomUUID()}`,
      threadId: failingThreadId,
      title: "Builder: failure check",
      modelSelection: { instanceId: FAILING_INSTANCE_ID, model: MOCK_MODEL },
      initialMessage: {
        ...launchInput.initialMessage,
        messageId: `host-check:message:${NodeCrypto.randomUUID()}`,
      },
      hostOptions: undefined,
    });
    const failedSettle = await waitForSettledRun(client, failingThreadId, new Set());
    check(failedSettle.run.status === "failed", "The failing provider run must fail.");
    const providerFailures = await errorTurnFailures(client, failingThreadId);
    check(
      providerFailures.some((failure) => failure.kind === "auth"),
      `Expected an auth failure kind: ${JSON.stringify(providerFailures)}`,
    );
    check(
      providerFailures.some((failure) =>
        `${String(failure.message)} ${String(failure.detail ?? "")}`.includes(
          "Missing Authentication header",
        ),
      ),
      `Expected the provider text in the failure: ${JSON.stringify(providerFailures)}`,
    );

    const modeSet = record(
      await client.call("server.setHostDefaultRuntimeMode", { runtimeMode: "approval-required" }),
    );
    check(
      modeSet.effective === "approval-required",
      `Expected the live default runtime mode: ${JSON.stringify(modeSet)}`,
    );
    const settingsAfterMode = record(await client.call("server.getSettings", {}));
    check(
      settingsAfterMode.defaultRuntimeMode === "approval-required",
      "server.getSettings must show the live default runtime mode.",
    );
    const modeCleared = record(
      await client.call("server.setHostDefaultRuntimeMode", { runtimeMode: null }),
    );
    check(
      modeCleared.effective === "full-access",
      `Clearing the live default must restore the startup default: ${JSON.stringify(modeCleared)}`,
    );

    const opencodeOff = record(
      await client.call("server.setHostProviderDriverEnabled", {
        driver: "opencode",
        enabled: false,
      }),
    );
    check(
      JSON.stringify(opencodeOff.disabledDrivers) === JSON.stringify(["ollama", "opencode"]),
      `OpenCode off must turn Ollama off too: ${JSON.stringify(opencodeOff)}`,
    );
    const settingsOpencodeOff = record(await client.call("server.getSettings", {}));
    const instancesOff = record(settingsOpencodeOff.providerInstances);
    check(
      record(instancesOff.opencode).enabled === false &&
        record(instancesOff.ollama).enabled === false,
      `The provider list must show OpenCode and Ollama as off: ${JSON.stringify(instancesOff).slice(0, 800)}`,
    );
    await client.call("server.setHostProviderDriverEnabled", { driver: "opencode", enabled: true });
    const ollamaOff = record(
      await client.call("server.setHostProviderDriverEnabled", {
        driver: "ollama",
        enabled: false,
      }),
    );
    check(
      JSON.stringify(ollamaOff.disabledDrivers) === JSON.stringify(["ollama"]),
      `Ollama off must leave OpenCode on: ${JSON.stringify(ollamaOff)}`,
    );
    const ollamaOn = record(
      await client.call("server.setHostProviderDriverEnabled", { driver: "ollama", enabled: true }),
    );
    check(list(ollamaOn.disabledDrivers).length === 0, "All drivers must be on again.");

    await client.call("server.setHostProviderDriverEnabled", {
      driver: "antigravity",
      enabled: false,
    });
    const offLaunchExit = await client.callExit("orchestration.launchThread", {
      ...launchInput,
      commandId: `host-check:launch:${NodeCrypto.randomUUID()}`,
      threadId: `host-check:${NodeCrypto.randomUUID()}`,
      hostOptions: undefined,
    });
    check(offLaunchExit._tag === "Failure", "A new thread must not start on a driver that is off.");
    check(
      failureText(offLaunchExit).includes("turned the antigravity provider off"),
      `A new thread on a driver that is off must name the host switch: ${failureText(offLaunchExit)}`,
    );
    const offFollowUpExit = await client.callExit("orchestration.dispatchCommand", {
      type: "message.dispatch",
      commandId: `host-check:follow-up:${NodeCrypto.randomUUID()}`,
      threadId,
      messageId: `host-check:message:${NodeCrypto.randomUUID()}`,
      text: "Say hello while the provider is off.",
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
    check(
      offFollowUpExit._tag === "Failure" &&
        failureText(offFollowUpExit).includes("turned the antigravity provider off"),
      `A follow-up on a driver that is off must fail with the host message: ${failureText(offFollowUpExit)}`,
    );
    await client.call("server.updateSettings", { patch: { confirmThreadArchive: true } });
    await client.call("server.setHostProviderDriverEnabled", {
      driver: "antigravity",
      enabled: true,
    });
    const settingsBackOn = record(await client.call("server.getSettings", {}));
    check(
      record(record(settingsBackOn.providerInstances)[PROVIDER_INSTANCE_ID]).enabled === true,
      "A settings write while a driver is off must not store it as off.",
    );

    return {
      ok: true,
      origin,
      sessionAuth: "Authorization: Bearer <MARION_CODE_DEV_AUTH_TOKEN>, no Origin header",
      socketUrl: "ws://127.0.0.1:<port>/ws?orchestrationProtocol=2",
      defaultRuntimeMode: settings.defaultRuntimeMode,
      launchInput,
      launchResultKeys: Object.keys(launched),
      hostOptionsOutcome,
      agentSessionRequestMethods: sessionRequests.map((request) => request.method),
      browserRefusals,
      providerFailures,
      liveDefaultRuntimeMode: { set: modeSet, cleared: modeCleared },
      driverSwitches: {
        opencodeOff: opencodeOff.disabledDrivers,
        ollamaOff: ollamaOff.disabledDrivers,
        newThreadWhileOff: failureText(offLaunchExit).slice(0, 400),
        followUpWhileOff: failureText(offFollowUpExit).slice(0, 400),
      },
      subscriptionEnd,
      streamKinds: [...new Set(streamKinds)],
      eventTypes: [...new Set(eventTypes)],
      runStatus: settledRun?.status,
      messages,
      turnItems,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      serverOutputTail: outputTail,
    };
  } finally {
    client?.close();
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null) {
        resolve();
        return;
      }
      const force = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
    });
    NodeFS.rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

const report = await run();
if (reportPath !== undefined) {
  NodeFS.mkdirSync(NodePath.dirname(reportPath), { recursive: true });
  NodeFS.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok === true ? 0 : 1;
