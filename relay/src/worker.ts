import { DurableObject } from "cloudflare:workers";
import {
  isWebhookRelayToken,
  WEBHOOK_RELAY_HOST_PATH,
  WEBHOOK_RELAY_PING,
  WEBHOOK_RELAY_PONG,
} from "../../packages/contracts/src/webhook-relay-protocol";
import { isRelayHostState, type RelaySocket, WebhookRelayCore } from "./relay-core";

interface Env {
  RELAY_TOKEN: string;
  RELAY: DurableObjectNamespace<WebhookRelayObject>;
}

const RELAY_OBJECT_NAME = "relay";

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.RELAY.get(env.RELAY.idFromName(RELAY_OBJECT_NAME)).fetch(request);
  },
} satisfies ExportedHandler<Env>;

export class WebhookRelayObject extends DurableObject<Env> {
  readonly #core: WebhookRelayCore;
  readonly #sockets = new WeakMap<WebSocket, RelaySocket>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#core = new WebhookRelayCore({ token: env.RELAY_TOKEN });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(WEBHOOK_RELAY_PING, WEBHOOK_RELAY_PONG));
    for (const ws of ctx.getWebSockets()) {
      const state = ws.deserializeAttachment();
      if (isRelayHostState(state) && state.authenticated) this.#core.restoreHost(this.#socket(ws), state);
      else this.#socket(ws).close(4013, "reconnect");
    }
  }

  override async fetch(request: Request): Promise<Response> {
    if (!isWebhookRelayToken(this.env.RELAY_TOKEN)) return new Response("RELAY_TOKEN is not set.", { status: 500 });
    const { pathname } = new URL(request.url);
    if (pathname !== WEBHOOK_RELAY_HOST_PATH)
      return this.#core.handleRequest(request, request.headers.get("cf-connecting-ip") ?? "unknown");
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
    const address = request.headers.get("cf-connecting-ip") ?? "unknown";
    const refused = this.#core.hostAdmission(address);
    if (refused) return refused;
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    this.#core.hostOpened(this.#socket(server), address);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const socket = this.#socket(ws);
    if (typeof message !== "string") {
      socket.close(1003, "text only");
      this.#core.hostClosed(socket);
      return;
    }
    await this.#core.hostMessage(socket, message);
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.#core.hostClosed(this.#socket(ws));
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.#core.hostClosed(this.#socket(ws));
  }

  #socket(ws: WebSocket): RelaySocket {
    const known = this.#sockets.get(ws);
    if (known) return known;
    const socket: RelaySocket = {
      send: (text) => ws.send(text),
      close: (code, reason) => {
        try {
          ws.close(code, reason);
        } catch {
          return;
        }
      },
      remember: (state) => ws.serializeAttachment(state),
    };
    this.#sockets.set(ws, socket);
    return socket;
  }
}
