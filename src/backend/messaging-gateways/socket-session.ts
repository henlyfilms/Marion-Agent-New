import type { GatewayErrorReason } from "@marion/contracts/ipc";
import type WebSocket from "ws";
import { GatewayHttpError } from "./gateway-driver";

export function socketClosed(
  socket: WebSocket,
  signal: AbortSignal,
  planned: ReadonlySet<number>,
  reasonForCode: (code: number) => GatewayErrorReason | null,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => socket.terminate();
    signal.addEventListener("abort", abort, { once: true });
    let failed: GatewayErrorReason | null = null;
    socket.on("error", () => {
      failed ??= "network";
    });
    socket.on("close", (code) => {
      signal.removeEventListener("abort", abort);
      const reason = reasonForCode(code) ?? failed;
      if (reason !== null && !signal.aborted) reject(new GatewayHttpError(reason));
      else if (planned.has(code) || signal.aborted) resolve();
      else reject(new GatewayHttpError("network"));
    });
  });
}
