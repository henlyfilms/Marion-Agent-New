import {
  decodePhoneClientMessage,
  encodePhoneEvent,
  encodePhoneMessage,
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
});
