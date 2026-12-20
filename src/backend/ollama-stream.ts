import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Effect, Schema } from "effect";

export interface OllamaStreamLimits {
  readonly connectMs: number;
  readonly firstAnswerMs: number;
  readonly silenceMs: number;
  readonly checkMs: number;
  readonly now: () => number;
}

export const OLLAMA_STREAM_LIMITS: OllamaStreamLimits = {
  connectMs: 30_000,
  firstAnswerMs: 20 * 60_000,
  silenceMs: 15 * 60_000,
  checkMs: 60_000,
  now: Date.now,
};

const ERROR_BODY_BYTES = 64 * 1024;

class OllamaStreamFailed extends Schema.TaggedError<OllamaStreamFailed>()("OllamaStreamFailed", {
  reason: Schema.Literals(["unreachable", "stalled"]),
}) {}

interface StreamActivity {
  at: number;
  answered: boolean;
}

interface StreamRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: string;
  readonly signal: AbortSignal;
}

function openStream(input: StreamRequest, connectMs: number): Promise<IncomingMessage> {
  const secure = input.url.startsWith("https:");
  return new Promise((resolve, reject) => {
    const request = (secure ? httpsRequest : httpRequest)(input.url, {
      method: "POST",
      headers: { ...Object.fromEntries(input.headers), "content-length": String(Buffer.byteLength(input.body)) },
      agent: false,
      signal: input.signal,
    });
    const waiting = setTimeout(() => request.destroy(new Error("The connection did not open in time.")), connectMs);
    waiting.unref();
    const opened = () => clearTimeout(waiting);
    request.once("socket", (socket) => {
      if (socket.connecting) socket.once(secure ? "secureConnect" : "connect", opened);
      else opened();
    });
    request.once("response", (response) => {
      opened();
      response.on("error", () => undefined);
      resolve(response);
    });
    request.on("error", (error) => {
      opened();
      reject(error);
    });
    request.end(input.body);
  });
}

const watchActivity = Effect.fn("OllamaStream.watchActivity")(function* (
  activity: StreamActivity,
  limits: OllamaStreamLimits,
) {
  for (;;) {
    const before = limits.now();
    yield* Effect.sleep(limits.checkMs);
    const current = limits.now();
    const asleep = current - before - limits.checkMs;
    if (asleep > limits.checkMs) activity.at = Math.min(current, activity.at + asleep);
    const limit = activity.answered ? limits.silenceMs : limits.firstAnswerMs;
    if (current - activity.at >= limit) return yield* new OllamaStreamFailed({ reason: "stalled" });
  }
});

export const postOllamaStream = Effect.fn("OllamaStream.post")(function* <E>(
  input: StreamRequest,
  limits: OllamaStreamLimits,
  read: {
    readonly refused: (status: number, text: string) => Effect.Effect<never, E>;
    readonly line: (line: string) => Effect.Effect<void, E>;
  },
) {
  const activity: StreamActivity = { at: limits.now(), answered: false };
  const unreachable = () => new OllamaStreamFailed({ reason: "unreachable" });
  const readAll = (signal: AbortSignal) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: () => openStream({ ...input, signal }, limits.connectMs),
        catch: unreachable,
      });
      const status = response.statusCode ?? 0;
      const accepted = status >= 200 && status < 300;
      const parts = response[Symbol.asyncIterator]();
      const decoder = new TextDecoder();
      let pending = "";
      let remaining = ERROR_BODY_BYTES;
      for (;;) {
        const part = yield* Effect.tryPromise({ try: () => parts.next(), catch: unreachable });
        if (part.done) break;
        activity.at = limits.now();
        activity.answered = true;
        if (!accepted) {
          const bytes = part.value.subarray(0, remaining);
          remaining -= bytes.byteLength;
          pending += decoder.decode(bytes, { stream: true });
          if (remaining === 0) {
            response.destroy();
            break;
          }
          continue;
        }
        pending += decoder.decode(part.value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) yield* read.line(line);
      }
      pending += decoder.decode();
      if (!accepted) return yield* read.refused(status, pending);
      yield* read.line(pending);
    });
  yield* Effect.acquireUseRelease(
    Effect.sync(() => new AbortController()),
    (controller) =>
      Effect.raceFirst(readAll(AbortSignal.any([input.signal, controller.signal])), watchActivity(activity, limits)),
    (controller) => Effect.sync(() => controller.abort()),
  );
});
