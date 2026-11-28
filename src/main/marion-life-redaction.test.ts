import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redactText } from "@openbot/logging";
import { Effect, Result } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { type MarionLifeFetch, marionLifeClient, redactMarionLifeKey } from "./marion-life-client";
import { VoiceApiKeyStore } from "./voice-api-key-store";

const KEY = "mb_live_7f3c9a1e5d2b4c8f0a6e3d1b9c7a5e2f";
const ENDPOINT = "https://marionberry.app/api/mcp";

function answer(status: number, body: unknown): MarionLifeFetch {
  return async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function failureOf(fetcher: MarionLifeFetch, tool = "add_task") {
  const outcome = await Effect.runPromise(Effect.result(marionLifeClient(ENDPOINT, fetcher).callTool(KEY, tool, {})));
  if (Result.isSuccess(outcome)) throw new Error("The call succeeded.");
  return outcome.failure;
}

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

describe("Marion Life key redaction", () => {
  it("sends the key only in the Authorization header", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher: MarionLifeFetch = async (url, init) => {
      seen.push({ url, init });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { ok: true } } }));
    };
    await Effect.runPromise(marionLifeClient(ENDPOINT, fetcher).callTool(KEY, "get_today", { date: "today" }));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).not.toContain(KEY);
    expect(String(seen[0]?.init.body)).not.toContain(KEY);
    expect(new Headers(seen[0]?.init.headers).get("Authorization")).toBe(`Bearer ${KEY}`);
  });

  it("removes the key from a server error that repeats it", async () => {
    const failure = await failureOf(
      answer(200, { jsonrpc: "2.0", id: 1, error: { code: -32000, message: `bad token ${KEY} for user` } }),
    );
    expect(failure.kind).toBe("failed");
    expect(failure.message).not.toContain(KEY);
    expect(failure.message).toContain("[redacted]");
  });

  it("removes the key from a tool result error", async () => {
    const failure = await failureOf(
      answer(200, {
        jsonrpc: "2.0",
        id: 1,
        result: { isError: true, content: [{ type: "text", text: `key ${KEY}` }] },
      }),
    );
    expect(failure.message).not.toContain(KEY);
  });

  it("gives no key in a refused or unreachable call", async () => {
    const refused = await failureOf(answer(401, {}));
    expect(refused.kind).toBe("refused");
    expect(refused.message).not.toContain(KEY);
    const unreachable = await failureOf(async () => {
      throw new Error(`connect failed with ${KEY}`);
    });
    expect(unreachable.kind).toBe("uncertain");
    expect(unreachable.message).not.toContain(KEY);
  });

  it("marks a write without a clear answer as uncertain", async () => {
    expect((await failureOf(answer(502, {}))).kind).toBe("uncertain");
  });

  it("knows a missing tool", async () => {
    const failure = await failureOf(
      answer(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "Unknown tool" } }),
      "save_agent_sessions",
    );
    expect(failure.kind).toBe("missing-tool");
  });

  it("replaces every copy of the key in text", () => {
    expect(redactMarionLifeKey(`${KEY} and ${KEY}`, KEY)).toBe("[redacted] and [redacted]");
    expect(redactMarionLifeKey("no key", null)).toBe("no key");
  });

  it("keeps the saved key encrypted on disk and hides it from logs", async () => {
    const folder = await mkdtemp(join(tmpdir(), "marion-life-key-"));
    folders.push(folder);
    const path = join(folder, "marion-life-key.json");
    const cipher = {
      canPersist: () => true,
      encrypt: (value: string) => Buffer.from([...value].reverse().join(""), "utf8"),
      decrypt: (value: Buffer) => [...value.toString("utf8")].reverse().join(""),
    };
    const store = new VoiceApiKeyStore({ path, cipher });
    await Effect.runPromise(store.set(KEY));
    expect(await readFile(path, "utf8")).not.toContain(KEY);
    expect(redactText(`Marion Life call with ${KEY}`)).not.toContain(KEY);
    const loaded = new VoiceApiKeyStore({ path, cipher });
    await Effect.runPromise(loaded.load());
    expect(loaded.get()).toBe(KEY);
  });
});
