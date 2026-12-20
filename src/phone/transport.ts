import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import {
  decodePhoneServerMessage,
  encodePhoneCall,
  encodePhoneMessage,
  PHONE_SOCKET_PATH,
  PHONE_UPLOAD_PATH,
  PHONE_UPLOAD_TIMEOUT_MS,
  type PhoneCallMessage,
  type PhoneServerMessage,
  type PhoneValue,
} from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { translateFor } from "@marion/i18n";

type Listener = (event: PhoneIpcEvent, ...args: unknown[]) => void;

export interface PhoneIpcEvent {
  readonly sender: null;
}

interface PendingCall {
  channel: string;
  message: PhoneCallMessage;
  sent: boolean;
  resolve: (value: PhoneValue) => void;
  reject: (error: Error) => void;
}

type EventMessage = Extract<PhoneServerMessage, { t: "event" }>;

export type PhoneConnectionState = "connecting" | "online" | "catching-up" | "offline";

export interface PhoneResync {
  restarted: boolean;
}

interface PendingResync {
  epoch: string;
  seq: number;
  restarted: boolean;
}

const t = translateFor("en");
const RECONNECT_DELAYS_MS = [300, 1_000, 2_000, 4_000, 8_000];
const PAIRING_RESET_CODE = 4001;
const PHONE_EVENT: PhoneIpcEvent = Object.freeze({ sender: null });
const RECENT_AGENT_LIMIT = 8;
const AGENT_EVENT_CHANNEL = IPC_ENDPOINTS.agent.scopedEvent.channel;
const CONVERSATION_EVENTS = new Set([
  "conversation",
  "conversation-page",
  "conversation-delta",
  "conversation-invalidated",
  "turn-progress",
]);

function remoteError(channel: string, name: string, message: string): Error {
  const error = new Error(`Error invoking remote method '${channel}': ${name}: ${message}`);
  error.name = name;
  return error;
}

function conversationAgentId(args: readonly unknown[]): string | null {
  const scoped = args[0];
  if (!isDynamicRecord(scoped) || !isDynamicRecord(scoped.event)) return null;
  const event = scoped.event;
  if (typeof event.type !== "string" || !CONVERSATION_EVENTS.has(event.type)) return null;
  if (typeof event.agentId === "string") return event.agentId;
  const holder = isDynamicRecord(event.snapshot) ? event.snapshot : isDynamicRecord(event.page) ? event.page : null;
  return holder && typeof holder.agentId === "string" ? holder.agentId : null;
}

class PhoneTransport {
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #pending = new Map<number, PendingCall>();
  readonly #stateListeners = new Set<(state: PhoneConnectionState) => void>();
  readonly #resyncListeners = new Set<(resync: PhoneResync) => void>();
  readonly #recentAgents: string[] = [];
  readonly #reports: string[] = [];
  #uploads = Promise.resolve();
  #activeUpload: AbortController | null = null;
  #socket: WebSocket | null = null;
  #nextId = 1;
  #attempt = 0;
  #epoch: string | null = null;
  #lastSeq = 0;
  #held: EventMessage[] | null = null;
  #pendingResync: PendingResync | null = null;
  #state: PhoneConnectionState = "connecting";
  #retrying = false;

  get state(): PhoneConnectionState {
    return this.#state;
  }

  get busy(): boolean {
    return this.#pending.size > 0;
  }

  onState(listener: (state: PhoneConnectionState) => void): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  onResync(listener: (resync: PhoneResync) => void): () => void {
    this.#resyncListeners.add(listener);
    return () => this.#resyncListeners.delete(listener);
  }

  call(channel: string, payload: PhoneValue): Promise<PhoneValue> {
    return new Promise((resolve, reject) => {
      const id = this.#nextId;
      this.#nextId += 1;
      const pending: PendingCall = {
        channel,
        message: { t: "call", id, channel, payload },
        sent: false,
        resolve,
        reject,
      };
      this.#pending.set(id, pending);
      this.#flush();
    });
  }

  on(channel: string, listener: Listener): void {
    let listeners = this.#listeners.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.#listeners.set(channel, listeners);
    }
    listeners.add(listener);
    this.#connect();
  }

  off(channel: string, listener: Listener): void {
    this.#listeners.get(channel)?.delete(listener);
  }

  report(text: string, error: unknown): void {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    this.#reports.push(`${text} (${detail})`.slice(0, 600));
    if (this.#reports.length > 20) this.#reports.shift();
    this.#sendReports();
  }

  #sendReports(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const text of this.#reports.splice(0)) socket.send(encodePhoneMessage({ t: "log", text }));
  }

  hasListener(channel: string): boolean {
    return (this.#listeners.get(channel)?.size ?? 0) > 0;
  }

  emitLocal(channel: string, args: readonly unknown[]): void {
    for (const listener of this.#listeners.get(channel) ?? []) listener(PHONE_EVENT, ...args);
  }

  refresh(): void {
    const socket = this.#socket;
    if (!socket) {
      this.reconnectNow();
      return;
    }
    socket.close(4000, "refresh");
    this.#socket = null;
    this.#closed(4000);
  }

  reconnectNow(): void {
    if (this.#socket) {
      if (this.#socket.readyState === WebSocket.OPEN) return;
      if (this.#socket.readyState === WebSocket.CONNECTING) return;
    }
    this.#attempt = 0;
    this.#connect();
  }

  #setState(state: PhoneConnectionState): void {
    if (this.#state === state) return;
    this.#state = state;
    document.documentElement.dataset.marionPhoneConnection = state;
    for (const listener of this.#stateListeners) listener(state);
  }

  #connect(): void {
    if (this.#socket) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}${PHONE_SOCKET_PATH}`);
    this.#socket = socket;
    if (this.#state !== "connecting") this.#setState("catching-up");
    socket.addEventListener("open", () => {
      this.#attempt = 0;
      this.#held = [];
      socket.send(
        encodePhoneMessage({ t: "resume", epoch: this.#epoch, seq: this.#lastSeq, agents: [...this.#recentAgents] }),
      );
      this.#flush();
      this.#sendReports();
    });
    socket.addEventListener("message", (event) => this.#receive(String(event.data)));
    socket.addEventListener("close", (event) => {
      if (this.#socket === socket) this.#closed(event.code);
    });
  }

  #flush(): void {
    this.#connect();
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const pending of this.#pending.values()) {
      if (pending.sent) continue;
      pending.sent = true;
      try {
        const data = encodePhoneCall(pending.message);
        if (data === null) {
          this.#pending.delete(pending.message.id);
          pending.reject(new Error(t("app.phone.requestTooLarge")));
          continue;
        }
        if (typeof data === "string") socket.send(data);
        else this.#uploads = this.#uploads.then(() => this.#upload(pending, data));
      } catch (error) {
        this.#pending.delete(pending.message.id);
        pending.reject(remoteError(pending.channel, "Error", String(error)));
      }
    }
  }

  async #upload(pending: PendingCall, body: Blob): Promise<void> {
    const id = pending.message.id;
    if (!this.#pending.has(id)) return;
    const upload = new AbortController();
    this.#activeUpload = upload;
    const deadline = setTimeout(() => upload.abort(), PHONE_UPLOAD_TIMEOUT_MS);
    try {
      const response = await fetch(PHONE_UPLOAD_PATH, {
        method: "POST",
        body,
        mode: "same-origin",
        referrerPolicy: "same-origin",
        redirect: "error",
        signal: upload.signal,
      });
      if (!response.ok) throw new Error(`${t("composer.upload.failed")} (HTTP ${response.status}).`);
      const message = decodePhoneServerMessage(await response.text());
      if (message?.t !== "result" || message.id !== id) throw new Error(t("composer.upload.failed"));
      this.#finish(message);
    } catch (error) {
      if (this.#pending.delete(id)) pending.reject(remoteError(pending.channel, "Error", String(error)));
    } finally {
      clearTimeout(deadline);
      this.#activeUpload = null;
    }
  }

  #deliver(message: EventMessage): void {
    if (message.seq > 0) {
      if (message.seq <= this.#lastSeq) return;
      this.#lastSeq = message.seq;
    }
    if (message.channel === AGENT_EVENT_CHANNEL) this.#noteAgent(conversationAgentId(message.args));
    for (const listener of this.#listeners.get(message.channel) ?? []) {
      try {
        listener(PHONE_EVENT, ...message.args);
      } catch (error) {
        this.report(`A listener for ${message.channel} failed`, error);
      }
    }
  }

  #noteAgent(agentId: string | null): void {
    if (agentId === null) return;
    const index = this.#recentAgents.indexOf(agentId);
    if (index === 0) return;
    if (index > 0) this.#recentAgents.splice(index, 1);
    this.#recentAgents.unshift(agentId);
    this.#recentAgents.length = Math.min(this.#recentAgents.length, RECENT_AGENT_LIMIT);
  }

  #receive(text: string): void {
    const message = decodePhoneServerMessage(text);
    if (message === null) return;
    if (message.t === "event") {
      if (this.#held && message.seq > 0) this.#held.push(message);
      else this.#deliver(message);
      return;
    }
    if (message.t === "resumed") {
      this.#resumed(message.epoch, message.seq, message.full);
      return;
    }
    if (message.t === "synced") {
      this.#synced();
      return;
    }
    this.#finish(message);
  }

  #finish(message: Extract<PhoneServerMessage, { t: "result" }>): void {
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    if (message.ok) {
      pending.resolve(message.value);
      return;
    }
    pending.reject(remoteError(pending.channel, message.error?.name ?? "Error", message.error?.message ?? ""));
  }

  #resumed(epoch: string, seq: number, full: boolean): void {
    if (full) {
      this.#pendingResync = { epoch, seq: Math.max(seq, 0), restarted: this.#epoch !== null && this.#epoch !== epoch };
      this.#setState("catching-up");
      return;
    }
    this.#epoch = epoch;
    if (this.#lastSeq === 0) this.#lastSeq = Math.max(seq, 0);
    this.#releaseHeld();
    this.#setState("online");
  }

  #synced(): void {
    const resync = this.#pendingResync;
    this.#pendingResync = null;
    if (resync) {
      this.#epoch = resync.epoch;
      this.#lastSeq = resync.seq;
      this.#releaseHeld();
    }
    this.#setState("online");
    if (!resync) return;
    for (const listener of this.#resyncListeners) {
      try {
        listener({ restarted: resync.restarted });
      } catch (error) {
        this.report("A refresh after the reconnect failed", error);
      }
    }
  }

  #releaseHeld(): void {
    const held = (this.#held ?? []).sort((left, right) => left.seq - right.seq);
    this.#held = null;
    for (const message of held) this.#deliver(message);
  }

  #closed(code: number): void {
    this.#socket = null;
    this.#activeUpload?.abort();
    this.#held = null;
    this.#pendingResync = null;
    for (const [id, pending] of this.#pending) {
      if (!pending.sent) continue;
      this.#pending.delete(id);
      pending.reject(remoteError(pending.channel, "Error", "The connection to your Mac was lost."));
    }
    if (code === PAIRING_RESET_CODE) {
      location.assign("/pair");
      return;
    }
    this.#setState("offline");
    if (code === 4000) {
      this.#attempt = 0;
      this.#connect();
      return;
    }
    void this.#retry();
  }

  async #retry(): Promise<void> {
    if (this.#retrying) return;
    this.#retrying = true;
    try {
      for (;;) {
        const delay = RECONNECT_DELAYS_MS[Math.min(this.#attempt, RECONNECT_DELAYS_MS.length - 1)];
        this.#attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (this.#socket) return;
        let status = 0;
        try {
          status = (await fetch("/", { method: "HEAD", cache: "no-store" })).status;
        } catch (error) {
          if (this.#attempt === RECONNECT_DELAYS_MS.length) this.report("The Mac is not reachable", error);
          continue;
        }
        if (status === 401) {
          location.assign("/pair");
          return;
        }
        this.#connect();
        return;
      }
    } finally {
      this.#retrying = false;
    }
  }
}

export const phoneTransport = new PhoneTransport();
