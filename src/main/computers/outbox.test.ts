import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ComputerOffline } from "./computer-link";
import { Outbox } from "./outbox";

function message(text: string, agentId = "builder"): PhoneValue {
  return { serverId: "local", payload: { agentId, text, clientMessageId: `id-${text}` } };
}

class Laptop {
  online = true;
  losesAnswers = false;
  received: string[] = [];
  readonly #ids = new Set<string>();

  readonly send = async (payload: PhoneValue): Promise<PhoneValue> => {
    if (!this.online) throw new ComputerOffline("away", false);
    const input = isDynamicRecord(payload) && isDynamicRecord(payload.payload) ? payload.payload : {};
    const id = String(input.clientMessageId);
    if (!this.#ids.has(id)) {
      this.#ids.add(id);
      this.received.push(String(input.text));
    }
    if (this.losesAnswers) throw new ComputerOffline("away", true);
    return { messageId: id, deliveries: [] };
  };
}

describe("Outbox", () => {
  let folder = "";
  let laptop: Laptop;
  let outbox: Outbox;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "outbox-"));
    laptop = new Laptop();
    outbox = new Outbox(join(folder, "outbox.json"), () => undefined);
  });

  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("keeps messages for a computer that is away, also after a restart, and sends them once and in order", async () => {
    laptop.online = false;
    for (const text of ["one", "two", "three"]) await outbox.send("laptop", message(text), laptop.send);
    const restarted = new Outbox(join(folder, "outbox.json"), () => undefined);
    await restarted.load();
    laptop.online = true;
    await Promise.all([restarted.flush("laptop", laptop.send), restarted.flush("laptop", laptop.send)]);
    expect(laptop.received).toEqual(["one", "two", "three"]);
    expect(restarted.waiting("laptop")).toEqual([]);
  });

  it("keeps the messages for a bot that moves, and sends the others", async () => {
    const moving = new Set(["builder"]);
    const held = new Outbox(
      join(folder, "outbox.json"),
      () => undefined,
      (agentId) => moving.has(agentId),
    );
    await held.send("laptop", message("one"), laptop.send);
    await held.send("laptop", message("other", "chief"), laptop.send);
    await held.flush("laptop", laptop.send);
    expect(laptop.received).toEqual(["other"]);
    expect(held.waiting("laptop").map(({ text }) => text)).toEqual(["one"]);
    moving.clear();
    await held.flush("laptop", laptop.send);
    expect(laptop.received).toEqual(["other", "one"]);
  });

  it("does not double a message whose answer got lost", async () => {
    laptop.losesAnswers = true;
    await outbox.send("laptop", message("one"), laptop.send);
    expect(outbox.waiting("laptop")).toHaveLength(1);
    laptop.losesAnswers = false;
    await outbox.flush("laptop", laptop.send);
    expect(laptop.received).toEqual(["one"]);
    expect(outbox.waiting("laptop")).toEqual([]);
  });

  it("does not let a new message overtake one that still waits", async () => {
    laptop.online = false;
    await outbox.send("laptop", message("first"), laptop.send);
    laptop.online = true;
    await outbox.send("laptop", message("second"), laptop.send);
    expect(laptop.received).toEqual([]);
    await outbox.flush("laptop", laptop.send);
    expect(laptop.received).toEqual(["first", "second"]);
  });

  it("shows why a message was refused, and goes on with the next one", async () => {
    laptop.online = false;
    await outbox.send("laptop", message("bad"), laptop.send);
    await outbox.send("laptop", message("good"), laptop.send);
    laptop.online = true;
    await outbox.flush("laptop", async (payload) => {
      if (JSON.stringify(payload).includes("bad")) throw new Error("This bot is gone.");
      return laptop.send(payload);
    });
    expect(outbox.waiting("laptop")).toMatchObject([{ text: "bad", problem: "This bot is gone." }]);
    expect(laptop.received).toEqual(["good"]);
  });

  it("keeps a message in its place while the bot moves, and lets messages to other bots pass", async () => {
    laptop.online = false;
    for (const entry of [message("one"), message("two"), message("other", "chief")])
      await outbox.send("laptop", entry, laptop.send);
    laptop.online = true;
    const moving = async (payload: PhoneValue) => {
      if (JSON.stringify(payload).includes("builder")) throw new Error(sourceText("error.backend.recipientMoving"));
      return laptop.send(payload);
    };
    await outbox.flush("laptop", moving);
    expect(laptop.received).toEqual(["other"]);
    expect(outbox.waiting("laptop").map(({ text, problem }) => [text, problem])).toEqual([
      ["one", null],
      ["two", null],
    ]);
    await outbox.flush("laptop", laptop.send);
    expect(laptop.received).toEqual(["other", "one", "two"]);
  });
});
