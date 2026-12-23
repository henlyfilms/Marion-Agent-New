import { request as httpRequest, type IncomingMessage } from "node:http";
import {
  decodePhoneServerMessage,
  encodePhoneCall,
  encodePhoneMessage,
  PHONE_MESSAGE_LIMIT,
  PHONE_SOCKET_PATH,
  PHONE_UPLOAD_PATH,
  PHONE_UPLOAD_TIMEOUT_MS,
  type PhoneCallMessage,
  type PhoneServerMessage,
  type PhoneValue,
  phoneResourcePath,
} from "@marion/contracts/phone-wire";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { WebSocket } from "ws";
import { PHONE_SESSION_COOKIE } from "../phone-access/phone-server";

const logger = createMarionLogger("computer-link");

const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 5_000, 10_000, 20_000, 20_000, 20_000, 20_000, 60_000];
const HANDSHAKE_TIMEOUT_MS = 15_000;
const PING_AFTER_MS = 10_000;
const SILENCE_LIMIT_MS = 25_000;
const SEND_WITHIN_MS = 20_000;
const RESULT_LIMIT = 64 * 1024 * 1024;
const RESOURCE_TIMEOUT_MS = 60_000;

export interface LinkEndpoint {
  tunnelPort: number;
  remotePort: number;
  session: string;
}

export type LinkState = "connecting" | "online" | "offline";

export interface ComputerLinkOptions {
  name: string;
  endpoint: () => Promise<LinkEndpoint>;
  stateChanged: (state: LinkState) => void;
  received: (channel: string, args: readonly PhoneValue[]) => void;
  resynced: () => void;
  openAgents: () => readonly string[];
  unreachable: () => string;
}

type EventMessage = Extract<PhoneServerMessage, { t: "event" }>;
type ResultMessage = Extract<PhoneServerMessage, { t: "result" }>;

interface PendingCall {
  message: PhoneCallMessage;
  sent: boolean;
  unsent: ReturnType<typeof setTimeout>;
  resolve: (value: PhoneValue) => void;
  reject: (error: Error) => void;
}

export class ComputerOffline extends Error {
  override readonly name = "ComputerOffline";
  readonly sent: boolean;

  constructor(message: string, sent: boolean) {
    super(message);
    this.sent = sent;
  }
}

function linkHeaders(endpoint: LinkEndpoint): Record<string, string> {
  const host = `127.0.0.1:${endpoint.remotePort}`;
  return { Host: host, Origin: `http://${host}`, Cookie: `${PHONE_SESSION_COOKIE}=${endpoint.session}` };
}

function remoteError(message: ResultMessage): Error {
  const error = new Error(message.error?.message ?? "");
  error.name = message.error?.name ?? "Error";
  return error;
}

function webBody(response: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks = response[Symbol.asyncIterator]();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done === true) controller.close();
      else controller.enqueue(new Uint8Array(Buffer.from(next.value)));
    },
    cancel() {
      response.destroy();
    },
  });
}

async function readText(response: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) throw new Error("The answer of the other computer is too large.");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class ComputerLink {
  readonly #options: ComputerLinkOptions;
  readonly #pending = new Map<number, PendingCall>();
  #uploads: Promise<void> = Promise.resolve();
  #endpoint: LinkEndpoint | null = null;
  #socket: WebSocket | null = null;
  #state: LinkState = "offline";
  #running = false;
  #generation = 0;
  #attempt = 0;
  #retry: ReturnType<typeof setTimeout> | null = null;
  #silence: ReturnType<typeof setTimeout> | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #nextId = 1;
  #epoch: string | null = null;
  #lastSeq = 0;
  #held: EventMessage[] | null = null;
  #resync: { epoch: string; seq: number } | null = null;

  constructor(options: ComputerLinkOptions) {
    this.#options = options;
  }

  get state(): LinkState {
    return this.#state;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#attempt = 0;
    void this.#connect();
  }

  wake(): void {
    if (!this.#running || this.#state === "online") return;
    this.#attempt = 0;
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    if (!this.#socket && this.#state === "offline") void this.#connect();
  }

  stop(): void {
    this.#running = false;
    this.#generation += 1;
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    this.#lost();
  }

  call(channel: string, payload: PhoneValue): Promise<PhoneValue> {
    if (this.#state === "offline") return Promise.reject(new ComputerOffline(this.#options.unreachable(), false));
    return new Promise((resolve, reject) => {
      const id = this.#nextId;
      this.#nextId += 1;
      const unsent = setTimeout(() => {
        this.#pending.delete(id);
        reject(new ComputerOffline(this.#options.unreachable(), false));
      }, SEND_WITHIN_MS);
      const message: PhoneCallMessage = { t: "call", id, channel, payload };
      this.#pending.set(id, { message, sent: false, unsent, resolve, reject });
      this.#flush();
    });
  }

  async resource(url: string, headers: Readonly<Record<string, string>>): Promise<Response> {
    const path = phoneResourcePath(url);
    const endpoint = this.#endpoint;
    if (path === null || endpoint === null || this.#state !== "online") return new Response(null, { status: 503 });
    const response = await this.#request(endpoint, "GET", path, headers, null, RESOURCE_TIMEOUT_MS);
    const status = response.statusCode ?? 502;
    const answer = new Headers();
    for (const [name, value] of Object.entries(response.headers))
      if (typeof value === "string" && name !== "connection" && name !== "transfer-encoding" && name !== "keep-alive")
        answer.set(name, value);
    if (status === 204 || status === 304) {
      response.resume();
      return new Response(null, { status, headers: answer });
    }
    return new Response(webBody(response), { status, headers: answer });
  }

  #request(
    endpoint: LinkEndpoint,
    method: "GET" | "POST",
    path: string,
    headers: Readonly<Record<string, string>>,
    body: Buffer | null,
    timeout: number,
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const request = httpRequest(
        {
          host: "127.0.0.1",
          port: endpoint.tunnelPort,
          method,
          path,
          timeout,
          headers: {
            ...headers,
            ...linkHeaders(endpoint),
            ...(body ? { "Content-Type": "application/octet-stream", "Content-Length": body.length } : {}),
          },
        },
        resolve,
      );
      request.on("timeout", () => request.destroy(new Error("The other computer did not answer in time.")));
      request.on("error", reject);
      request.end(body ?? undefined);
    });
  }

  #setState(state: LinkState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.#options.stateChanged(state);
  }

  async #connect(): Promise<void> {
    const generation = ++this.#generation;
    this.#setState("connecting");
    let endpoint: LinkEndpoint;
    try {
      endpoint = await this.#options.endpoint();
    } catch (error) {
      if (generation !== this.#generation) return;
      logger.info("Another computer is not reachable.", { computer: this.#options.name, error: toLogValue(error) });
      this.#lost();
      this.#scheduleRetry();
      return;
    }
    if (generation !== this.#generation) return;
    this.#endpoint = endpoint;
    const socket = new WebSocket(`ws://127.0.0.1:${endpoint.tunnelPort}${PHONE_SOCKET_PATH}`, {
      headers: linkHeaders(endpoint),
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      maxPayload: RESULT_LIMIT,
    });
    this.#socket = socket;
    const current = () => this.#socket === socket;
    socket.on("upgrade", (response) => response.socket.on("data", () => current() && this.#heard()));
    socket.on("open", () => {
      if (!current()) return;
      this.#held = [];
      this.#ping = setInterval(() => socket.ping(), PING_AFTER_MS);
      this.#ping.unref();
      this.#heard();
      socket.send(
        encodePhoneMessage({
          t: "resume",
          epoch: this.#epoch,
          seq: this.#lastSeq,
          agents: this.#options.openAgents(),
        }),
      );
      this.#flush();
    });
    socket.on("message", (data) => {
      if (current()) this.#receive(data.toString());
    });
    socket.on("error", (error) =>
      logger.info("The connection to another computer failed.", {
        computer: this.#options.name,
        error: toLogValue(error),
      }),
    );
    socket.on("close", () => {
      if (!current()) return;
      this.#lost();
      this.#scheduleRetry();
    });
  }

  #heard(): void {
    if (this.#silence) clearTimeout(this.#silence);
    const socket = this.#socket;
    this.#silence = setTimeout(() => socket?.terminate(), SILENCE_LIMIT_MS);
    this.#silence.unref();
  }

  #lost(): void {
    if (this.#silence) clearTimeout(this.#silence);
    this.#silence = null;
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = null;
    const socket = this.#socket;
    this.#socket = null;
    this.#endpoint = null;
    this.#held = null;
    this.#resync = null;
    this.#setState("offline");
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.unsent);
      pending.reject(new ComputerOffline(this.#options.unreachable(), pending.sent));
    }
    socket?.terminate();
  }

  #scheduleRetry(): void {
    if (!this.#running || this.#retry) return;
    const delay = RECONNECT_DELAYS_MS[Math.min(this.#attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 60_000;
    this.#attempt += 1;
    this.#retry = setTimeout(() => {
      this.#retry = null;
      if (this.#running && !this.#socket) void this.#connect();
    }, delay);
    this.#retry.unref();
  }

  #flush(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const pending of this.#pending.values()) {
      if (pending.sent) continue;
      pending.sent = true;
      clearTimeout(pending.unsent);
      const data = encodePhoneCall(pending.message);
      if (typeof data === "string" && data.length <= PHONE_MESSAGE_LIMIT) {
        socket.send(data);
        continue;
      }
      if (data === null || typeof data === "string") {
        this.#pending.delete(pending.message.id);
        pending.reject(new Error("The request is too large for the other computer."));
        continue;
      }
      this.#uploads = this.#uploads.then(() => this.#upload(pending, data));
    }
  }

  async #upload(pending: PendingCall, body: Blob): Promise<void> {
    const id = pending.message.id;
    const endpoint = this.#endpoint;
    if (!endpoint || !this.#pending.has(id)) return;
    try {
      const bytes = Buffer.from(await body.arrayBuffer());
      const { response, text } = await this.#request(
        endpoint,
        "POST",
        PHONE_UPLOAD_PATH,
        {},
        bytes,
        PHONE_UPLOAD_TIMEOUT_MS,
      )
        .then(async (answer) => ({ response: answer, text: await readText(answer, RESULT_LIMIT) }))
        .catch((error: unknown) => {
          logger.info("A file did not reach another computer.", toLogValue(error));
          throw new ComputerOffline(this.#options.unreachable(), true);
        });
      const message = response.statusCode === 200 ? decodePhoneServerMessage(text) : null;
      if (message?.t !== "result" || message.id !== id)
        throw new Error(`The other computer refused the file (HTTP ${response.statusCode ?? 0}).`);
      this.#finish(message);
    } catch (error) {
      if (this.#pending.delete(id)) pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #receive(text: string): void {
    const message = decodePhoneServerMessage(text);
    if (message === null) return;
    switch (message.t) {
      case "event":
        if (this.#held && message.seq > 0) this.#held.push(message);
        else this.#deliver(message);
        return;
      case "resumed":
        if (message.full) {
          this.#resync = { epoch: message.epoch, seq: message.seq };
          return;
        }
        this.#epoch = message.epoch;
        if (this.#lastSeq === 0) this.#lastSeq = message.seq;
        this.#ready(false);
        return;
      case "synced":
        if (!this.#resync) return;
        this.#epoch = this.#resync.epoch;
        this.#lastSeq = this.#resync.seq;
        this.#ready(true);
        return;
      default:
        this.#finish(message);
    }
  }

  #ready(full: boolean): void {
    this.#resync = null;
    const held = (this.#held ?? []).sort((left, right) => left.seq - right.seq);
    this.#held = null;
    this.#attempt = 0;
    for (const message of held) this.#deliver(message);
    this.#setState("online");
    if (full) this.#options.resynced();
  }

  #deliver(message: EventMessage): void {
    if (message.seq > 0) {
      if (message.seq <= this.#lastSeq) return;
      this.#lastSeq = message.seq;
    }
    this.#options.received(message.channel, message.args);
  }

  #finish(message: ResultMessage): void {
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    if (message.ok) pending.resolve(message.value);
    else pending.reject(remoteError(message));
  }
}
