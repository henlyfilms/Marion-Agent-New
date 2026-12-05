import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveModelFamilyLogo } from "@marion/brand/model-family";
import {
  composedCustomModelId,
  customModelKey,
  customProviderOfModel,
  isAgentModel,
  savedCustomModelId,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { ollamaRouteChanges } from "../src/backend/agent/ollama-route";
import type { AgentClient } from "../src/backend/agent-client";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { customProvidersOn, OPENCODE_PROFILE_CONFIG, openCodeConfigEnv } from "../src/backend/opencode-config";
import { type AppServerNotification, getArray, getRecord, getString, isRecord } from "../src/backend/protocol";
import { type BuiltInProviderDriver, requireProviderDriver } from "../src/backend/provider-drivers";
import { CustomProviderStore } from "../src/main/custom-provider-store";
import { runTurn, startThread, stopClients, xorCipher } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.marion-build/ollama-direct-route-e2e");
const NAMESPACED = "huihui_ai/Qwen3.8-abliterated:27b";
const HF_MODEL = "hf.co/owner/repo:quant";
const MLX_MODEL = "qwen3.8:27b-mlx";
const SAVED_MODEL = "qwen3.5:9b";
const HIDDEN_MODEL = "llama3.2:1b";
const SLOW_MODEL = "slow/model:1b";
const MISSING_MODEL = "not-pulled:7b";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

interface ChatRequest {
  model: string;
  roles: string[];
  stringContents: boolean;
  images: number;
  lastUser: string;
}

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}

const report: {
  passed: boolean;
  checks: Check[];
  chats: ChatRequest[];
  openCodeLookups: number;
  openCodeSpawns: number;
  error?: string;
} = { passed: false, checks: [], chats: [], openCodeLookups: 0, openCodeSpawns: 0 };

function check(name: string, run: () => void): void {
  try {
    run();
    report.checks.push({ name, passed: true });
  } catch (error) {
    report.checks.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

const root = await mkdtemp(join(tmpdir(), "marion-ollama-e2e-"));
const clients: AgentClient[] = [];
const state = { online: true, tags: true, slowAborted: false };
const slow: { release: (() => void) | null } = { release: null };

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  void handle(request, response).catch((error: unknown) => {
    response.writeHead(500);
    response.end(String(error));
  });
});

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(Buffer.from(part));
  return Buffer.concat(chunks).toString("utf8");
}

async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (!state.online) {
    request.socket.destroy();
    return;
  }
  if (request.url === "/api/tags") {
    if (!state.tags) {
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not found" }));
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    const names = [SAVED_MODEL, NAMESPACED, HF_MODEL, MLX_MODEL, HIDDEN_MODEL, SLOW_MODEL];
    response.end(JSON.stringify({ models: names.map((name) => ({ name, model: name })) }));
    return;
  }
  if (request.url === "/v1/models") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: [{ id: SAVED_MODEL }, { id: "phi4-mini:latest" }] }));
    return;
  }
  if (request.url !== "/api/chat" || request.method !== "POST") {
    response.writeHead(404);
    response.end();
    return;
  }
  const sent = JSON.parse(await body(request));
  const messages = getArray(sent, "messages");
  const last = messages.at(-1);
  report.chats.push({
    model: getString(sent, "model") ?? "",
    roles: messages.map((message) => getString(message, "role") ?? ""),
    stringContents: messages.every((message) => isRecord(message) && typeof message.content === "string"),
    images: getArray(last, "images").length,
    lastUser: getString(last, "content") ?? "",
  });
  const model = getString(sent, "model") ?? "";
  if (model === MISSING_MODEL) {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: `model "${model}" not found, try pulling it first` }));
    return;
  }
  response.writeHead(200, { "content-type": "application/x-ndjson" });
  const line = (value: unknown) => response.write(`${JSON.stringify(value)}\n`);
  if (model === SLOW_MODEL) {
    line({ model, message: { role: "assistant", content: "Thinking" }, done: false });
    await new Promise<void>((release) => {
      slow.release = release;
      request.on("close", () => {
        state.slowAborted = true;
        release();
      });
    });
    response.end();
    return;
  }
  for (const part of ["Hello", " from", " local", " Ollama."])
    line({ model, message: { role: "assistant", content: part }, done: false });
  line({ model, message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 12, eval_count: 4 });
  response.end();
}

function instrument(driver: BuiltInProviderDriver): void {
  const resolveCli = driver.resolveCli;
  const createClient = driver.createClient;
  Reflect.set(driver, "resolveCli", (input?: { bundledExecutable?: string | null }) => {
    report.openCodeLookups += 1;
    return resolveCli(input);
  });
  Reflect.set(driver, "createClient", (...args: Parameters<BuiltInProviderDriver["createClient"]>) => {
    report.openCodeSpawns += 1;
    return createClient(...args);
  });
}

function collect(client: AgentClient): AppServerNotification[] {
  const seen: AppServerNotification[] = [];
  client.on("notification", (notification) => seen.push(notification));
  return seen;
}

try {
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The fake Ollama server has no port.");
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  const home = join(root, "home");
  const workspace = join(root, "workspace");
  await mkdir(home, { recursive: true });
  await mkdir(workspace, { recursive: true });
  process.env.HOME = home;
  process.env.PATH = join(root, "empty-bin");
  delete process.env.MARION_OPENCODE_PATH;
  const openCode = requireProviderDriver("opencode");
  instrument(openCode);

  check("mixed-case and slash-namespaced IDs survive the ID helpers", () => {
    for (const modelId of [NAMESPACED, HF_MODEL, MLX_MODEL]) {
      const listed = composedCustomModelId("ollama", modelId);
      assert.equal(listed, `ollama/${modelId}`);
      assert.ok(isAgentModel(listed), `${listed} must be a valid agent model.`);
      assert.equal(customModelKey("ollama", modelId), modelId);
      assert.equal(savedCustomModelId("ollama", "ollama", modelId), listed);
      assert.equal(customProviderOfModel(listed, [{ id: "ollama" }, { id: "ollama-oc" }])?.id, "ollama");
    }
    assert.equal(resolveModelFamilyLogo(`ollama/${NAMESPACED}`, "ollama"), "qwen");
    assert.equal(resolveModelFamilyLogo(`ollama/${HF_MODEL}`, "ollama"), "ollama");
  });

  const providersFile = join(root, "user-data", "custom-providers.json");
  const store = new CustomProviderStore({ path: providersFile, cipher: xorCipher });
  await runCauseEffect(store.load());
  await runCauseEffect(
    store.save({
      id: "ollama",
      name: "Ollama",
      baseUrl,
      apiKey: null,
      headers: [],
      models: [{ id: SAVED_MODEL, name: SAVED_MODEL }],
      hiddenModels: [HIDDEN_MODEL],
    }),
  );
  await runCauseEffect(
    store.save({
      id: "ollama-oc",
      name: "Ollama via OpenCode",
      baseUrl,
      apiKey: null,
      headers: [],
      models: [{ id: SAVED_MODEL, name: SAVED_MODEL }],
      harness: "opencode",
    }),
  );

  check("an Ollama endpoint saved without a harness runs on the direct Ollama route", () => {
    const listed = store.list();
    assert.equal(listed.find((endpoint) => endpoint.id === "ollama")?.harness, "ollama");
    assert.equal(listed.find((endpoint) => endpoint.id === "ollama-oc")?.harness, "opencode");
  });

  const summaries = await runCauseEffect(store.refreshDiscoveredModels());
  check("live /api/tags models merge with saved models and honour explicit hides", () => {
    const ids = store
      .configs()
      .find((endpoint) => endpoint.id === "ollama")
      ?.models.map((model) => model.id);
    assert.deepEqual(ids, [SAVED_MODEL, NAMESPACED, HF_MODEL, MLX_MODEL, SLOW_MODEL]);
    assert.equal(summaries.find((endpoint) => endpoint.id === "ollama")?.discovery, "online");
    assert.deepEqual(
      summaries.find((endpoint) => endpoint.id === "ollama")?.models.map((model) => model.id),
      [SAVED_MODEL],
      "Discovered models must not be saved as the owner's own models.",
    );
  });

  state.online = false;
  const offline = await runCauseEffect(store.refreshDiscoveredModels());
  check("an offline Ollama keeps the saved and the last discovered models", () => {
    assert.equal(offline.find((endpoint) => endpoint.id === "ollama")?.discovery, "offline");
    assert.ok(
      store
        .configs()
        .find((endpoint) => endpoint.id === "ollama")
        ?.models.some((model) => model.id === NAMESPACED),
    );
  });
  state.online = true;

  state.tags = false;
  await runCauseEffect(store.refreshDiscoveredModels());
  check("/v1/models is the fallback when /api/tags is missing", () => {
    const ids = store
      .configs()
      .find((endpoint) => endpoint.id === "ollama")
      ?.models.map((model) => model.id);
    assert.ok(ids?.includes("phi4-mini:latest"));
  });
  state.tags = true;
  await runCauseEffect(store.refreshDiscoveredModels());

  const savedFile = JSON.parse(await readFile(providersFile, "utf8"));
  const restarted = new CustomProviderStore({ path: providersFile, cipher: xorCipher });
  await runCauseEffect(restarted.load());
  const legacyFile = join(root, "legacy", "custom-providers.json");
  await mkdir(join(root, "legacy"), { recursive: true });
  await writeFile(
    legacyFile,
    `${JSON.stringify({ version: 1, providers: [{ id: "ollama", name: "Ollama", baseUrl, models: [{ id: NAMESPACED, name: NAMESPACED }], secret: null }] })}\n`,
  );
  const legacy = new CustomProviderStore({ path: legacyFile, cipher: xorCipher });
  await runCauseEffect(legacy.load());
  check("saved harness choices survive a restart and a legacy file reads as the direct route", () => {
    const providers = getArray(savedFile, "providers");
    assert.equal(
      getString(
        providers.find((entry) => getString(entry, "id") === "ollama"),
        "harness",
      ),
      null,
    );
    assert.equal(
      getString(
        providers.find((entry) => getString(entry, "id") === "ollama-oc"),
        "harness",
      ),
      "opencode",
    );
    assert.equal(restarted.list().find((endpoint) => endpoint.id === "ollama")?.harness, "ollama");
    assert.equal(restarted.list().find((endpoint) => endpoint.id === "ollama-oc")?.harness, "opencode");
    assert.equal(legacy.list()[0]?.harness, "ollama");
  });

  check("a persisted OpenCode · ollama/... profile moves to the direct route with its exact model ID", () => {
    const harnessOf = (endpointId: string) =>
      restarted.configs().find((endpoint) => endpoint.id === endpointId)?.harness ?? null;
    const changes = ollamaRouteChanges(
      [
        {
          id: "reporter",
          provider: "opencode",
          model: `ollama/${NAMESPACED}`,
          backupModels: {
            automatic: true,
            order: [
              { provider: "opencode", model: `ollama/${SAVED_MODEL}` },
              { provider: "claude", model: "claude-opus-5-5" },
            ],
          },
        },
        { id: "explicit", provider: "opencode", model: `ollama-oc/${SAVED_MODEL}` },
        { id: "free", provider: "opencode", model: "opencode/big-pickle" },
        { id: "moved", provider: "ollama", model: `ollama/${HF_MODEL}` },
      ],
      harnessOf,
    );
    assert.deepEqual(changes, [
      {
        agentId: "reporter",
        provider: "ollama",
        model: `ollama/${NAMESPACED}`,
        backupModels: {
          automatic: true,
          order: [
            { provider: "ollama", model: `ollama/${SAVED_MODEL}` },
            { provider: "claude", model: "claude-opus-5-5" },
          ],
        },
      },
    ]);
  });

  const driver = requireProviderDriver("ollama");
  const cli = await runCauseEffect(driver.resolveCli());
  const client = driver.createClient(cli, 30_000, {
    apiKey: () => null,
    customProviders: () => restarted.configs(),
    mcpServers: () => [],
  });
  clients.push(client);
  const seen = collect(client);
  client.start();

  const listed = await runCauseEffect(client.request("model/list", {}, (value) => value));
  const listedIds = getArray(listed, "data").flatMap((model) => getString(model, "model") ?? []);
  check("the direct route lists live namespaced models and not the explicit OpenCode endpoint", () => {
    assert.ok(listedIds.includes(`ollama/${NAMESPACED}`));
    assert.ok(listedIds.includes(`ollama/${HF_MODEL}`));
    assert.ok(!listedIds.includes(`ollama/${HIDDEN_MODEL}`));
    assert.ok(!listedIds.some((id) => id.startsWith("ollama-oc/")));
  });

  const thread = await startThread(client, { cwd: workspace, developerInstructions: "Answer briefly." });
  const first = await runTurn(client, thread, { model: `ollama/${NAMESPACED}`, text: "hi", timeoutMs: 20_000 });
  const deltas = seen.filter((notification) => notification.method === "item/agentMessage/delta").length;
  check("a fresh chat streams over loopback with the exact model ID and plain-string messages", () => {
    assert.equal(first.status, "completed");
    assert.equal(first.reply, "Hello from local Ollama.");
    assert.ok(deltas >= 4, `Expected streamed deltas, got ${deltas}.`);
    const chat = report.chats.at(-1);
    assert.equal(chat?.model, NAMESPACED);
    assert.deepEqual(chat?.roles, ["system", "user"]);
    assert.equal(chat?.stringContents, true);
    assert.equal(chat?.lastUser, "hi");
  });

  const image = join(root, "dot.png");
  await writeFile(image, PNG);
  const second = await runTurn(client, thread, {
    model: `ollama/${HF_MODEL}`,
    text: "and this?",
    images: [image],
    timeoutMs: 20_000,
  });
  check("a continued chat sends the history and a benign image attachment", () => {
    assert.equal(second.status, "completed");
    const chat = report.chats.at(-1);
    assert.equal(chat?.model, HF_MODEL);
    assert.deepEqual(chat?.roles, ["system", "user", "assistant", "user"]);
    assert.equal(chat?.images, 1);
    assert.equal(chat?.stringContents, true);
  });

  const stopThread = await startThread(client, { cwd: workspace });
  const firstDelta = new Promise<string>((found) => {
    const listen = (notification: AppServerNotification) => {
      if (
        notification.method !== "item/agentMessage/delta" ||
        getString(notification.params, "threadId") !== stopThread
      )
        return;
      client.off("notification", listen);
      found(getString(notification.params, "turnId") ?? "");
    };
    client.on("notification", listen);
  });
  const stopping = runTurn(client, stopThread, { model: `ollama/${SLOW_MODEL}`, text: "long", timeoutMs: 20_000 });
  const turnId = await firstDelta;
  await runCauseEffect(client.request("turn/interrupt", { threadId: stopThread, turnId }, (value) => value));
  const stopped = await stopping;
  check("stop ends a streaming turn as interrupted and closes the request", () => {
    assert.equal(stopped.status, "interrupted");
    assert.equal(stopped.error, null);
  });
  slow.release?.();

  const missing = await runTurn(client, thread, { model: `ollama/${MISSING_MODEL}`, text: "hi", timeoutMs: 20_000 });
  check("an unknown model fails with the pull advice and the exact model ID", () => {
    assert.equal(missing.status, "failed");
    assert.equal(missing.error, sourceText("error.provider.ollamaModelMissing", { model: MISSING_MODEL }));
  });

  state.online = false;
  const down = await runTurn(client, thread, { model: `ollama/${NAMESPACED}`, text: "hi", timeoutMs: 20_000 });
  check("an offline Ollama fails at once with the start advice", () => {
    assert.equal(down.status, "failed");
    assert.equal(down.error, sourceText("error.provider.ollamaOffline", { url: `http://127.0.0.1:${address.port}` }));
  });
  state.online = true;

  check("the Ollama route made zero OpenCode lookups and zero OpenCode spawns", () => {
    assert.equal(report.openCodeLookups, 0);
    assert.equal(report.openCodeSpawns, 0);
  });

  const openCodeLayer = openCodeConfigEnv(
    OPENCODE_PROFILE_CONFIG,
    customProvidersOn(() => restarted.configs(), "opencode"),
    null,
  );
  const openCodeConfig = JSON.parse(openCodeLayer.OPENCODE_CONFIG_CONTENT ?? "{}");
  const openCodeModels = Object.keys(
    getRecord(getRecord(getRecord(openCodeConfig, "provider"), "ollama-oc"), "models") ?? {},
  );
  const lookup = await runCauseEffect(openCode.resolveCli({ bundledExecutable: null })).then(
    () => "found",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  check("an explicit OpenCode endpoint still goes to OpenCode with the live models", () => {
    assert.ok(openCodeModels.includes(NAMESPACED));
    assert.ok(!Object.keys(getRecord(openCodeConfig, "provider") ?? {}).includes("ollama"));
    assert.equal(report.openCodeLookups, 1);
    assert.notEqual(lookup, "found", "OpenCode is absent here, so the normal missing-CLI error must come back.");
  });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  slow.release?.();
  await stopClients(clients);
  server.closeAllConnections();
  await new Promise<void>((closed) => server.close(() => closed()));
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  const passed = report.checks.filter((entry) => entry.passed).length;
  process.stdout.write(
    `${report.passed ? "PASS" : "FAIL"} ollama direct route: ${passed}/${report.checks.length} checks. Report: ${join(OUT, "report.json")}\n`,
  );
  if (report.error) process.stdout.write(`${report.error}\n`);
}
