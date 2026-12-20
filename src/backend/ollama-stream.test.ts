import { createServer } from "node:http";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { OLLAMA_STREAM_LIMITS, postOllamaStream } from "./ollama-stream";

it("stops a non-2xx Ollama response after 64 KiB even if the server never ends the body", async () => {
  let closed = false;
  const server = createServer((_request, response) => {
    response.on("close", () => {
      closed = true;
    });
    response.writeHead(503);
    response.write("message: ");
    response.write("x".repeat(96 * 1024));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing test port.");
    const response = await Effect.runPromise(
      Effect.flip(
        postOllamaStream(
          {
            url: `http://127.0.0.1:${address.port}/api/chat`,
            headers: new Headers(),
            body: "{}",
            signal: AbortSignal.timeout(2_000),
          },
          OLLAMA_STREAM_LIMITS,
          {
            refused: (status, text) =>
              Effect.fail({ status, length: Buffer.byteLength(text), prefix: text.slice(0, 9) }),
            line: () => Effect.void,
          },
        ),
      ),
    );
    expect(response).toEqual({ status: 503, length: 64 * 1024, prefix: "message: " });
    await expect.poll(() => closed).toBe(true);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
