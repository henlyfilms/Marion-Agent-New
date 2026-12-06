import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { savedCustomModelId } from "@marion/contracts/ipc";
import {
  type LocalModelTarget,
  localModelTarget,
  type ModelLoadEmit,
  ModelLoadSignals,
  probeLocalModelResidency,
} from "../src/backend/agent/local-model-load";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { CustomProviderConfig } from "../src/backend/opencode-config";

const OUT = resolve(import.meta.dirname, "../.marion-build/local-model-loading");
const COLD_MODEL = "huihui_ai/Qwen3.8-abliterated:27b";
const WARM_MODEL = "qwen3.5:9b";

type PsMode = "listed" | "empty" | "broken" | "refused" | "not-ollama";

interface Report {
  passed: boolean;
  checks: string[];
  psRequests: { path: string; authorization: string | null }[];
  error?: string;
}

const report: Report = { passed: false, checks: [], psRequests: [] };
let psMode: PsMode = "listed";

function respond(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(body);
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  const authorization = typeof request.headers.authorization === "string" ? request.headers.authorization : null;
  report.psRequests.push({ path: request.url ?? "", authorization });
  if (request.url !== "/api/ps") return respond(response, 404, "{}");
  switch (psMode) {
    case "listed":
      return respond(
        response,
        200,
        JSON.stringify({ models: [{ name: WARM_MODEL, model: WARM_MODEL, size_vram: 1 }] }),
      );
    case "empty":
      return respond(response, 200, JSON.stringify({ models: [] }));
    case "broken":
      return respond(response, 200, "not json");
    case "refused":
      return respond(response, 500, JSON.stringify({ error: "boom" }));
    case "not-ollama":
      return respond(response, 200, JSON.stringify({ data: [] }));
  }
});

function check(name: string, run: () => void): void {
  run();
  report.checks.push(name);
}

async function residency(target: LocalModelTarget, mode: PsMode) {
  psMode = mode;
  return runCauseEffect(probeLocalModelResidency(target));
}

try {
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The fake Ollama server has no port.");
  const ollama: CustomProviderConfig = {
    id: "ollama",
    name: "Ollama",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    apiKey: "ollama-e2e-key",
    headers: [],
    models: [
      { id: COLD_MODEL, name: COLD_MODEL },
      { id: WARM_MODEL, name: WARM_MODEL },
    ],
    harness: "opencode",
  };
  const remote: CustomProviderConfig = {
    id: "cloud",
    name: "Cloud endpoint",
    baseUrl: "https://models.example.com/v1",
    apiKey: null,
    headers: [],
    models: [{ id: "big", name: "big" }],
    harness: "opencode",
  };
  const piOllama: CustomProviderConfig = { ...ollama, id: "pi-ollama", harness: "pi" };
  const directOllama: CustomProviderConfig = {
    ...ollama,
    id: "direct-ollama",
    baseUrl: `http://127.0.0.1:${address.port}`,
    harness: "ollama",
  };
  const providers = [ollama, remote, piOllama, directOllama];

  const coldId = savedCustomModelId(ollama.id, ollama.harness, COLD_MODEL);
  const warmId = savedCustomModelId(ollama.id, ollama.harness, WARM_MODEL);
  const coldTarget = localModelTarget(coldId, providers);
  const warmTarget = localModelTarget(warmId, providers);
  check("resolves loopback Ollama models, including namespaced ids, to their real Ollama name", () => {
    assert.equal(coldTarget?.model, COLD_MODEL);
    assert.equal(coldTarget?.root, `http://127.0.0.1:${address.port}`);
    assert.equal(warmTarget?.model, WARM_MODEL);
    assert.equal(
      localModelTarget(savedCustomModelId(piOllama.id, piOllama.harness, COLD_MODEL), providers)?.model,
      COLD_MODEL,
    );
    const direct = localModelTarget(savedCustomModelId(directOllama.id, directOllama.harness, COLD_MODEL), providers);
    assert.equal(direct?.root, `http://127.0.0.1:${address.port}`);
  });
  check("never probes remote endpoints, unknown models or built-in providers", () => {
    assert.equal(localModelTarget(savedCustomModelId(remote.id, remote.harness, "big"), providers), null);
    assert.equal(localModelTarget("ollama/not-saved", providers), null);
    assert.equal(localModelTarget("claude-opus-5-5", providers), null);
    assert.equal(localModelTarget(null, providers), null);
  });
  if (!coldTarget || !warmTarget) throw new Error("The targets did not resolve.");

  const results = {
    cold: await residency(coldTarget, "listed"),
    warm: await residency(warmTarget, "listed"),
    emptyCold: await residency(warmTarget, "empty"),
    broken: await residency(warmTarget, "broken"),
    refused: await residency(warmTarget, "refused"),
    notOllama: await residency(warmTarget, "not-ollama"),
  };
  check("reads residency from /api/ps and stays unknown on any doubt", () => {
    assert.deepEqual(results, {
      cold: "cold",
      warm: "resident",
      emptyCold: "cold",
      broken: "unknown",
      refused: "unknown",
      notOllama: "unknown",
    });
    assert.ok(report.psRequests.every((request) => request.path === "/api/ps"));
    assert.ok(report.psRequests.every((request) => request.authorization === "Bearer ollama-e2e-key"));
  });
  server.close();
  const unreachable = await runCauseEffect(probeLocalModelResidency(coldTarget));
  check("an unreachable Ollama is unknown, not cold", () => assert.equal(unreachable, "unknown"));

  const emitted: Parameters<ModelLoadEmit>[0][] = [];
  const signals = new ModelLoadSignals((event) => emitted.push(event));
  signals.begin("turn-cold", "agent", "thread");
  signals.probed("turn-cold", "cold");
  signals.output("turn-cold");
  signals.output("turn-cold");
  signals.end("turn-cold");
  signals.begin("turn-warm", "agent", "thread");
  signals.probed("turn-warm", "resident");
  signals.output("turn-warm");
  signals.begin("turn-fast", "agent", "thread");
  signals.output("turn-fast");
  signals.probed("turn-fast", "cold");
  signals.begin("turn-stopped", "agent", "thread");
  signals.probed("turn-stopped", "cold");
  signals.end("turn-stopped");
  signals.output("turn-stopped");
  signals.begin("turn-unknown", "agent", "thread");
  signals.probed("turn-unknown", "unknown");
  check("shows loading only between a cold probe and the first output or the end of the turn", () => {
    assert.deepEqual(
      emitted.map((event) => `${event.turnId}:${event.loading}`),
      ["turn-cold:true", "turn-cold:false", "turn-stopped:true", "turn-stopped:false"],
    );
    assert.equal(signals.loading("turn-cold"), false);
    assert.equal(signals.loading("turn-unknown"), false);
  });
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  server.close();
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(
    `${report.passed ? "passed" : "failed"} (${report.checks.length} checks): ${join(OUT, "report.json")}\n`,
  );
}
