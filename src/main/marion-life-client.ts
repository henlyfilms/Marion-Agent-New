import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect, Schema } from "effect";

const REQUEST_TIMEOUT_MS = 20_000;
const ERROR_TEXT_LIMIT = 200;

export const MARION_LIFE_FAILURES = [
  "missing-tool",
  "uncertain",
  "refused",
  "rate-limited",
  "too-large",
  "failed",
] as const;
export type MarionLifeFailureKind = (typeof MARION_LIFE_FAILURES)[number];

export class MarionLifeCallFailed extends Schema.TaggedError<MarionLifeCallFailed>()("MarionLifeCallFailed", {
  kind: Schema.Literals(MARION_LIFE_FAILURES),
  message: Schema.String,
}) {}

export type MarionLifeFetch = (url: string, init: RequestInit) => Promise<Response>;

export type MarionLifeValue = DynamicRecord | string | null;

export interface MarionLifeClient {
  listTools(key: string): Effect.Effect<string[], MarionLifeCallFailed>;
  callTool(key: string, name: string, args: DynamicRecord): Effect.Effect<MarionLifeValue, MarionLifeCallFailed>;
}

export function redactMarionLifeKey(text: string, key: string | null): string {
  if (!key) return text;
  return text.split(key).join("[redacted]");
}

function failed(kind: MarionLifeFailureKind, message: string, key: string): MarionLifeCallFailed {
  return new MarionLifeCallFailed({ kind, message: redactMarionLifeKey(message, key).slice(0, ERROR_TEXT_LIMIT) });
}

const MISSING_TOOL_TEXT = /unknown tool|no such tool|not found|doesn.t have that tool|there is no tool called/iu;

function parsedText(text: string): MarionLifeValue {
  try {
    const parsed = JSON.parse(text);
    return isDynamicRecord(parsed) ? parsed : text;
  } catch {
    return text;
  }
}

function resultValue(result: DynamicRecord | null): MarionLifeValue {
  if (result === null) return null;
  if (isDynamicRecord(result.structuredContent)) return result.structuredContent;
  const content = result.content;
  if (!Array.isArray(content)) return null;
  const text = content.find((part) => isDynamicRecord(part) && part.type === "text");
  if (!isDynamicRecord(text) || typeof text.text !== "string") return null;
  return parsedText(text.text);
}

function readBody(response: Response): Promise<DynamicRecord | null> {
  return response.text().then((text) => {
    const value = parsedText(text);
    return isDynamicRecord(value) ? value : null;
  });
}

function errorMessage(value: unknown): string {
  if (typeof value === "string") return value;
  if (isDynamicRecord(value)) {
    if (typeof value.error === "string") return value.error;
    if (typeof value.message === "string") return value.message;
  }
  return "request failed";
}

export function marionLifeClient(endpoint: string, fetcher: MarionLifeFetch = fetch): MarionLifeClient {
  let rpcId = 0;
  const rpc = (key: string, method: string, params: DynamicRecord, toolName: string | null) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetcher(endpoint, {
            method: "POST",
            redirect: "error",
            headers: {
              Authorization: `Bearer ${key}`,
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
          }),
        catch: () => failed("uncertain", "Marion Life did not respond.", key),
      });
      if (response.status >= 500)
        return yield* failed("uncertain", `Marion Life is not available now (HTTP ${response.status}).`, key);
      if (response.status === 401 || response.status === 403)
        return yield* failed("refused", "Marion Life refused the key. Make a new key in Marion Life.", key);
      if (response.status === 413) return yield* failed("too-large", "The request is too large for Marion Life.", key);
      if (response.status === 429) return yield* failed("rate-limited", "Marion Life limits the requests now.", key);
      const body = yield* Effect.tryPromise({
        try: () => readBody(response),
        catch: () => failed(response.ok ? "uncertain" : "failed", `Marion Life answered ${response.status}.`, key),
      });
      if (body === null) return yield* failed("uncertain", "Marion Life sent an answer that is not valid.", key);
      if (isDynamicRecord(body.error)) {
        const message = errorMessage(body.error);
        if (toolName !== null && (body.error.code === -32601 || MISSING_TOOL_TEXT.test(message)))
          return yield* failed("missing-tool", `Marion Life does not have the tool ${toolName} yet.`, key);
        return yield* failed("failed", `Marion Life: ${message}`, key);
      }
      if (!response.ok) return yield* failed("failed", `Marion Life answered ${response.status}.`, key);
      return isDynamicRecord(body.result) ? body.result : null;
    });

  return {
    listTools: (key) =>
      rpc(key, "tools/list", {}, null).pipe(
        Effect.map((result) => {
          const tools = result !== null && Array.isArray(result.tools) ? result.tools : [];
          return tools.flatMap((tool) => (isDynamicRecord(tool) && typeof tool.name === "string" ? [tool.name] : []));
        }),
      ),
    callTool: (key, name, args) =>
      rpc(key, "tools/call", { name, arguments: args }, name).pipe(
        Effect.flatMap((result) => {
          const value = resultValue(result);
          if (result !== null && result.isError === true) {
            const message = errorMessage(value);
            return Effect.fail(
              MISSING_TOOL_TEXT.test(message)
                ? failed("missing-tool", `Marion Life does not have the tool ${name} yet.`, key)
                : failed("failed", `Marion Life: ${message}`, key),
            );
          }
          return Effect.succeed(value);
        }),
      ),
  };
}

export function isMarionLifeAck(value: MarionLifeValue): boolean {
  return isDynamicRecord(value) && value.ok === true;
}
