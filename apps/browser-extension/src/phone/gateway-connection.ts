import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { readTeamHostCompatibility, TEAM_WEB_CLIENT_PROTOCOL } from "@openbot/contracts/team-protocol/current";
import type { SyncClientMessage } from "@openbot/contracts/team-protocol/sync-v1";
import { decodeTeamProtocolV2EventFrame, type TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import {
  decodeVoiceTranscription,
  VOICE_TRANSCRIPTION_ROUTES,
} from "@openbot/contracts/team-protocol/voice-transcription-v1";
import { base64ToBytes, bytesToBase64 } from "@openbot/team-client/base64";
import {
  decodeClientEventFrame,
  decodeClientResponseBody,
  encodeClientRequestBody,
} from "@openbot/team-client/forwarded-client-codec";
import type { RemoteTeamHost } from "@openbot/team-client/remote-directory";
import type { RemoteFileUpload } from "@openbot/team-client/remote-peer";
import { REMOTE_RETRY_COOLDOWN_MS, REMOTE_RETRY_DELAYS_MS } from "@openbot/team-client/remote-recovery";
import { currentText } from "@openbot/ui/text";
import type { HostConnection, HostConnectionEvents } from "../host-connection";
import { PERSONAL_HOST_ID, personalHost } from "./personal-host";

const TOKEN_PROTOCOL = "personal-token.";
const READY_FRAME = JSON.stringify({ kind: "ready" });
const READY_TIMEOUT_MS = 15_000;

class GatewayRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function eventsUrl(): string {
  const url = new URL(TEAM_API_ROUTES.events, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

function fileName(disposition: string | null): string {
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/iu)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {}
  }
  return disposition?.match(/filename="([^"]+)"/iu)?.[1] ?? "file";
}

function refusalText(status: number, body: unknown): string {
  const { t } = currentText();
  const record = isDynamicRecord(body) ? body : null;
  if (isString(record?.error) && record.error.trim()) return record.error.trim().slice(0, 300);
  if (status === 503) return t("extension.phone.hostNotReady");
  if (status === 502) return t("extension.phone.unreachable");
  return t("extension.connection.requestFailed");
}

export function createGatewayConnection(
  token: string,
  serverName: string,
  events: HostConnectionEvents,
): HostConnection {
  let socket: WebSocket | null = null;
  let disposed = false;
  let online = false;
  let retries = 0;
  let retryTimer: number | undefined;

  async function call(method: string, path: string, init: { body?: BodyInit; contentType?: string } = {}) {
    let response: Response;
    try {
      response = await fetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(init.contentType ? { "Content-Type": init.contentType } : {}),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        cache: "no-store",
        credentials: "omit",
      });
    } catch {
      throw new GatewayRequestError(0, "unreachable", currentText().t("extension.phone.unreachable"));
    }
    if (response.status === 401) events.sessionEnded();
    return response;
  }

  async function send(method: string, path: string, body: TeamProtocolV2Json = {}): Promise<TeamProtocolV2Json> {
    const response = await call(
      method,
      path,
      method === "GET"
        ? {}
        : { body: JSON.stringify(encodeClientRequestBody(method, path, body ?? {})), contentType: "application/json" },
    );
    const parsed = await response.json().catch(() => null);
    if (!response.ok)
      throw new GatewayRequestError(
        response.status,
        isDynamicRecord(parsed) && isString(parsed.code) ? parsed.code : "request_failed",
        refusalText(response.status, parsed),
      );
    return decodeClientResponseBody(method, path, response.status, parsed, true);
  }

  async function upload(path: string, file: RemoteFileUpload): Promise<TeamProtocolV2Json> {
    const response = await call("POST", path, {
      body: new Blob([base64ToBytes(file.base64)], { type: file.mimeType }),
      contentType: file.mimeType || "application/octet-stream",
    });
    const parsed = await response.json().catch(() => null);
    if (!response.ok)
      throw new GatewayRequestError(response.status, "upload_failed", refusalText(response.status, parsed));
    return decodeClientResponseBody("POST", path, response.status, parsed, true);
  }

  function announce(state: "connecting" | "online" | "offline", resync = false): void {
    events.state({ hostId: PERSONAL_HOST_ID, state, message: null, ...(resync ? { resync } : {}) });
  }

  function scheduleReconnect(): void {
    if (disposed || retryTimer !== undefined) return;
    const delay = REMOTE_RETRY_DELAYS_MS[retries] ?? REMOTE_RETRY_COOLDOWN_MS;
    retries += 1;
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      void openEvents().catch(() => scheduleReconnect());
    }, delay);
  }

  function openEvents(): Promise<void> {
    socket?.close();
    const next = new WebSocket(eventsUrl(), [`${TOKEN_PROTOCOL}${token}`]);
    socket = next;
    return new Promise<void>((resolve, reject) => {
      let ready = false;
      const timer = window.setTimeout(() => {
        if (ready) return;
        next.close();
        reject(new GatewayRequestError(0, "unreachable", currentText().t("extension.phone.unreachable")));
      }, READY_TIMEOUT_MS);
      next.addEventListener("message", (message) => {
        if (socket !== next || !isString(message.data)) return;
        if (message.data === READY_FRAME) {
          ready = true;
          window.clearTimeout(timer);
          const reconnected = online || retries > 0;
          online = true;
          retries = 0;
          announce("online", reconnected);
          resolve();
          return;
        }
        try {
          const decoded = decodeClientEventFrame(decodeTeamProtocolV2EventFrame(message.data), true);
          if (decoded.status === "known") events.event(decoded.event);
          else if (decoded.status === "sync") events.sync?.(decoded.message);
        } catch {
          return;
        }
      });
      next.addEventListener("close", () => {
        window.clearTimeout(timer);
        if (socket !== next) return;
        socket = null;
        if (!ready) {
          reject(new GatewayRequestError(0, "unreachable", currentText().t("extension.phone.unreachable")));
          return;
        }
        if (disposed) return;
        announce("offline");
        scheduleReconnect();
      });
    });
  }

  function reconnectNow(): void {
    if (disposed || socket?.readyState === WebSocket.OPEN) return;
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
    void openEvents().catch(() => scheduleReconnect());
  }
  const onVisible = () => {
    if (document.visibilityState === "visible") reconnectNow();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("online", reconnectNow);

  return {
    listHosts: async () => [personalHost(serverName)],
    async connect(_host: RemoteTeamHost) {
      if (socket?.readyState !== WebSocket.OPEN) await openEvents();
      const { support } = await readTeamHostCompatibility(
        () => send("GET", TEAM_API_ROUTES.compatibility),
        TEAM_WEB_CLIENT_PROTOCOL,
      );
      return support.capabilities;
    },
    request: async (method, path, decode, body, file) =>
      decode(file ? await upload(path, file) : await send(method, path, body)),
    async sendSync(message: SyncClientMessage) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    },
    async download(attachmentId) {
      const response = await call("GET", TEAM_API_ROUTES.attachment(attachmentId));
      if (!response.ok)
        throw new GatewayRequestError(response.status, "download_failed", refusalText(response.status, null));
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        name: fileName(response.headers.get("content-disposition")),
        mimeType: response.headers.get("content-type") || "application/octet-stream",
        base64: bytesToBase64(bytes),
      };
    },
    async transcribe(wav) {
      const answer = await upload(VOICE_TRANSCRIPTION_ROUTES.transcribe, {
        name: "dictation.wav",
        mimeType: "audio/wav",
        base64: bytesToBase64(wav),
      });
      return decodeVoiceTranscription(answer).text;
    },
    async dispose() {
      disposed = true;
      window.clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", reconnectNow);
      socket?.close();
      socket = null;
    },
  };
}
