import {
  decodePhoneServerMessage,
  encodePhoneMessage,
  PHONE_SOCKET_PATH,
  type PhoneCallMessage,
  type PhoneValue,
} from "@marion/contracts/phone-wire";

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

const RECONNECT_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
const PAIRING_RESET_CODE = 4001;
const PHONE_EVENT: PhoneIpcEvent = Object.freeze({ sender: null });

function remoteError(channel: string, name: string, message: string): Error {
  const error = new Error(`Error invoking remote method '${channel}': ${name}: ${message}`);
  error.name = name;
  return error;
}

class PhoneTransport {
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #pending = new Map<number, PendingCall>();
  #socket: WebSocket | null = null;
  #nextId = 1;
  #attempt = 0;
  #connectedOnce = false;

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

  #connect(): void {
    if (this.#socket) return;
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}${PHONE_SOCKET_PATH}`);
    this.#socket = socket;
    socket.addEventListener("open", () => {
      this.#attempt = 0;
      if (this.#connectedOnce) {
        location.reload();
        return;
      }
      this.#connectedOnce = true;
      this.#flush();
    });
    socket.addEventListener("message", (event) => this.#receive(String(event.data)));
    socket.addEventListener("close", (event) => this.#closed(event.code));
  }

  #flush(): void {
    this.#connect();
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    for (const pending of this.#pending.values()) {
      if (pending.sent) continue;
      pending.sent = true;
      socket.send(encodePhoneMessage(pending.message));
    }
  }

  #receive(text: string): void {
    const message = decodePhoneServerMessage(text);
    if (message === null) return;
    if (message.t === "event") {
      for (const listener of this.#listeners.get(message.channel) ?? []) listener(PHONE_EVENT, ...message.args);
      return;
    }
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    if (message.ok) {
      pending.resolve(message.value);
      return;
    }
    pending.reject(remoteError(pending.channel, message.error?.name ?? "Error", message.error?.message ?? ""));
  }

  #closed(code: number): void {
    this.#socket = null;
    for (const [id, pending] of this.#pending) {
      if (!pending.sent) continue;
      this.#pending.delete(id);
      pending.reject(remoteError(pending.channel, "Error", "The connection to your Mac was lost."));
    }
    if (code === PAIRING_RESET_CODE) {
      location.assign("/pair");
      return;
    }
    void this.#retry();
  }

  async #retry(): Promise<void> {
    const delay = RECONNECT_DELAYS_MS[Math.min(this.#attempt, RECONNECT_DELAYS_MS.length - 1)];
    this.#attempt += 1;
    await new Promise((resolve) => setTimeout(resolve, delay));
    try {
      const probe = await fetch("/", { method: "HEAD", cache: "no-store" });
      if (probe.status === 401) {
        location.assign("/pair");
        return;
      }
    } catch {
      void this.#retry();
      return;
    }
    this.#connect();
  }
}

export const phoneTransport = new PhoneTransport();
