import { isWebhookRelayToken, WEBHOOK_RELAY_HOST_PATH } from "../../packages/contracts/src/webhook-relay-protocol";
import { type RelaySocket, WebhookRelayCore, type WebhookRelayOptions } from "./relay-core";

interface HostSocketData {
  socket: RelaySocket | null;
  address: string;
}

export interface BunWebhookRelay {
  port: number;
  core: WebhookRelayCore;
  stop(): Promise<void>;
}

export function startBunWebhookRelay(
  options: WebhookRelayOptions & { port: number; hostname?: string },
): BunWebhookRelay {
  if (!isWebhookRelayToken(options.token)) throw new Error("RELAY_TOKEN must have 16 to 512 printable characters.");
  const core = new WebhookRelayCore(options);
  const server = Bun.serve<HostSocketData>({
    port: options.port,
    hostname: options.hostname ?? "0.0.0.0",
    fetch(request, current) {
      const { pathname } = new URL(request.url);
      if (pathname === WEBHOOK_RELAY_HOST_PATH) {
        const address = current.requestIP(request)?.address ?? "unknown";
        const refused = core.hostAdmission(address);
        if (refused) return refused;
        if (current.upgrade(request, { data: { socket: null, address } })) return undefined;
        return new Response(null, { status: 426 });
      }
      return core.handleRequest(request, current.requestIP(request)?.address ?? "unknown");
    },
    websocket: {
      maxPayloadLength: 256 * 1024,
      open(ws) {
        const socket: RelaySocket = {
          send: (text) => {
            ws.send(text);
          },
          close: (code, reason) => ws.close(code, reason),
        };
        ws.data.socket = socket;
        core.hostOpened(socket, ws.data.address);
      },
      message(ws, message) {
        const socket = ws.data.socket;
        if (!socket) return;
        if (typeof message !== "string") {
          socket.close(1003, "text only");
          core.hostClosed(socket);
          return;
        }
        void core.hostMessage(socket, message);
      },
      close(ws) {
        if (ws.data.socket) core.hostClosed(ws.data.socket);
      },
    },
  });
  return {
    port: server.port ?? options.port,
    core,
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const token = process.env.RELAY_TOKEN ?? "";
  const port = Number(process.env.PORT ?? "8787");
  if (!isWebhookRelayToken(token)) {
    console.error("Set RELAY_TOKEN to 16 to 512 printable characters, for example: openssl rand -hex 32");
    process.exit(1);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error("Set PORT to a number from 1 to 65535.");
    process.exit(1);
  }
  const relay = startBunWebhookRelay({ token, port });
  console.log(`Marion Agent webhook relay listens on port ${relay.port}.`);
}
