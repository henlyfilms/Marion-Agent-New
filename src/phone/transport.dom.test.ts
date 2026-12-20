import {
  decodePhoneClientMessage,
  decodePhoneUpload,
  encodePhoneEvent,
  encodePhoneMessage,
  encodePhoneResult,
  PHONE_MESSAGE_LIMIT,
  PHONE_UPLOAD_PATH,
  type PhoneResumeMessage,
} from "@marion/contracts/phone-wire";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PhoneResync } from "./transport";

const sockets: FakeSocket[] = [];

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly url: string;
  readyState = FakeSocket.CONNECTING;
  readonly sent: string[] = [];

  constructor(url: string) {
    super();
    this.url = url;
    sockets.push(this);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  receive(text: string): void {
    this.dispatchEvent(new MessageEvent("message", { data: text }));
  }

  resume(): PhoneResumeMessage {
    const message = decodePhoneClientMessage(this.sent[0] ?? "");
    if (message?.t !== "resume") throw new Error(`The first message was not a resume message: ${this.sent[0]}`);
    return message;
  }
}

function lastSocket(): FakeSocket {
  const socket = sockets.at(-1);
  if (!socket) throw new Error("The phone opened no socket.");
  return socket;
}

function resumed(socket: FakeSocket, epoch: string, seq: number, full: boolean): void {
  socket.receive(encodePhoneMessage({ t: "resumed", epoch, seq, full }));
}

beforeAll(() => {
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe("phone transport catch-up", () => {
  it("keeps the old position until a full refresh is complete, so a dropped refresh is asked for again", async () => {
    const { phoneTransport } = await import("./transport");
    const seen: string[] = [];
    const resyncs: PhoneResync[] = [];
    phoneTransport.onResync((resync) => resyncs.push(resync));
    phoneTransport.on("test:event", (_event, value) => seen.push(String(value)));

    const first = lastSocket();
    first.open();
    expect(first.resume()).toMatchObject({ epoch: null, seq: 0 });
    resumed(first, "epoch-a", 5, false);
    first.receive(encodePhoneEvent(6, "test:event", ["live-6"]));
    expect(seen).toEqual(["live-6"]);

    phoneTransport.refresh();
    const second = lastSocket();
    second.open();
    expect(second.resume()).toMatchObject({ epoch: "epoch-a", seq: 6 });
    resumed(second, "epoch-b", 3, true);
    second.receive(encodePhoneEvent(0, "test:event", ["snapshot-partial"]));
    expect(document.documentElement.dataset.marionPhoneConnection).toBe("catching-up");

    phoneTransport.refresh();
    const third = lastSocket();
    third.open();
    expect(third.resume()).toMatchObject({ epoch: "epoch-a", seq: 6 });
    expect(resyncs).toEqual([]);

    resumed(third, "epoch-b", 4, true);
    third.receive(encodePhoneEvent(0, "test:event", ["snapshot"]));
    third.receive(encodePhoneMessage({ t: "synced" }));
    third.receive(encodePhoneEvent(5, "test:event", ["live-5"]));
    expect(document.documentElement.dataset.marionPhoneConnection).toBe("online");
    expect(resyncs).toEqual([{ restarted: true }]);
    expect(seen).toEqual(["live-6", "snapshot-partial", "snapshot", "live-5"]);

    phoneTransport.refresh();
    const fourth = lastSocket();
    fourth.open();
    expect(fourth.resume()).toMatchObject({ epoch: "epoch-b", seq: 5 });
    resumed(fourth, "epoch-b", 5, false);
    expect(resyncs).toHaveLength(1);
  });

  it("cancels an in-flight transfer and discards queued files when the connection drops", async () => {
    const { phoneTransport } = await import("./transport");
    phoneTransport.reconnectNow();
    if (lastSocket().readyState !== FakeSocket.OPEN) lastSocket().open();
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          if (!init.signal) throw new Error("No upload signal.");
          signals.push(init.signal);
          init.signal.addEventListener("abort", () => reject(new Error("Aborted.")), { once: true });
        }),
    );
    const uploads = Promise.allSettled([
      phoneTransport.call("test:one", new Uint8Array([1])),
      phoneTransport.call("test:two", new Uint8Array([2])),
    ]);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    phoneTransport.refresh();
    expect((await uploads).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(phoneTransport.busy).toBe(false);
  });

  it("rejects oversized text before sending a phone call", async () => {
    const { phoneTransport } = await import("./transport");
    phoneTransport.reconnectNow();
    const socket = lastSocket();
    if (socket.readyState !== FakeSocket.OPEN) socket.open();
    const sends = socket.sent.length;
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(phoneTransport.call("test:oversize", "x".repeat(PHONE_MESSAGE_LIMIT))).rejects.toMatchObject({
      message: "This request is too large. Shorten the message or send the files separately.",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(socket.sent.length).toBe(sends);
    expect(phoneTransport.busy).toBe(false);
  });

  it("uses HTTP for file transfers, preserving order, and keeps chat on the live socket", async () => {
    const { phoneTransport } = await import("./transport");
    phoneTransport.reconnectNow();
    const socket = lastSocket();
    if (socket.readyState !== FakeSocket.OPEN) socket.open();
    const sends = socket.sent.length;
    const uploads: string[] = [];
    const fetchUpload = async (url: string, init: RequestInit) => {
      expect(url).toBe(PHONE_UPLOAD_PATH);
      expect(init).toMatchObject({ method: "POST", mode: "same-origin", referrerPolicy: "same-origin" });
      if (!(init.body instanceof Blob)) throw new Error("Expected a binary upload.");
      const data = await new Promise<ArrayBuffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(new Error("Invalid binary data."));
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(init.body instanceof Blob ? init.body : new Blob());
      });
      const message = decodePhoneUpload(new Uint8Array(data));
      if (!message) throw new Error("Invalid message.");
      uploads.push(message.channel);
      return new Response(encodePhoneResult(message.id, { value: message.payload }));
    };
    vi.stubGlobal("fetch", fetchUpload);
    const first = { file: new Uint8Array([0, 10, 255]), label: "one\ntwo" };
    const second = [new Uint8Array([5]), new Uint8Array([6])];
    const results = await Promise.all([
      phoneTransport.call("test:one", first),
      phoneTransport.call("test:two", second),
    ]);
    expect(uploads).toEqual(["test:one", "test:two"]);
    expect(results).toEqual([first, second]);
    expect(socket.sent.length).toBe(sends);
    const ack = phoneTransport.call("test:chat", "hello");
    const sent = decodePhoneClientMessage(socket.sent.at(-1) ?? "");
    if (sent?.t !== "call") throw new Error("No phone call.");
    socket.receive(encodePhoneResult(sent.id, { value: true }));
    await expect(ack).resolves.toBe(true);
  });
});
