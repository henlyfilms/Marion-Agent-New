import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SettingsCall, SharedSettings } from "./shared-settings";

const { app, profile } = IPC_ENDPOINTS;

class FakeComputer {
  completed = false;
  fullAccess = false;
  name: string | null = null;
  provider = "codex";
  appearance: Record<string, PhoneValue> = {};
  memories: { id: string; text: string; locked: boolean }[] = [];
  writes = 0;
  #next = 0;

  readonly call: SettingsCall = async (channel, payload) => {
    const input = Object(payload);
    switch (channel) {
      case app.getSetupState.channel:
        return { completed: this.completed, preferredProvider: "opencode", preferredModel: "ollama/local" };
      case app.saveSetup.channel:
        this.completed = true;
        return input;
      case profile.get.channel:
        return { id: "owner", name: this.name, avatarUrl: null, chatColor: null };
      case profile.updateName.channel:
        this.writes += 1;
        this.name = String(payload) || null;
        return null;
      case app.getFullAccessPreference.channel:
        return { enabled: this.fullAccess };
      case app.setFullAccessPreference.channel:
        this.writes += 1;
        this.fullAccess = input.enabled;
        return null;
      case app.getUniversalMemories.channel:
        return { memories: this.memories };
      case app.changeUniversalMemories.channel:
        this.#change(input);
        return { memories: this.memories };
      case app.getUniversalSkills.channel:
        return { skillIds: [] };
      case app.getModelDefaults.channel:
        return { provider: this.provider, providers: {}, quotaFallback: true };
      case app.setModelDefaults.channel:
        this.writes += 1;
        this.provider = input.provider;
        return null;
      case app.getAppAppearancePreference.channel:
        return this.appearance;
      case app.setAppAppearancePreference.channel:
        this.writes += 1;
        this.appearance = { ...this.appearance, ...input };
        return null;
      default:
        return {};
    }
  };

  #change(change: { action: string; id: string; text: string; locked: boolean }): void {
    this.writes += 1;
    if (change.action === "add") {
      this.#next += 1;
      this.memories = [...this.memories, { id: `m${this.#next}-${Math.random()}`, text: change.text, locked: false }];
    } else if (change.action === "delete") this.memories = this.memories.filter(({ id }) => id !== change.id);
    else
      this.memories = this.memories.map((memory) => (memory.id === change.id ? { ...memory, locked: true } : memory));
  }

  remember(...texts: string[]): void {
    for (const text of texts) void this.call(app.changeUniversalMemories.channel, { action: "add", text });
  }

  forget(text: string): void {
    this.memories = this.memories.filter((memory) => memory.text !== text);
  }

  get texts(): PhoneValue {
    return this.memories.map(({ text }) => text).sort();
  }
}

describe("SharedSettings", () => {
  let folder = "";
  let mac: FakeComputer;
  let laptop: FakeComputer;
  let settings: SharedSettings;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "shared-settings-"));
    mac = new FakeComputer();
    laptop = new FakeComputer();
    mac.completed = true;
    mac.name = "Owner";
    mac.fullAccess = true;
    mac.remember("Speak plainly", "Use metric units");
    settings = new SharedSettings(join(folder, "shared.json"), mac.call);
    await settings.share("laptop", laptop.call);
  });

  afterEach(() => rm(folder, { recursive: true, force: true }));

  it("sets up a new computer with the settings of this one, and then has nothing more to do", async () => {
    expect(laptop).toMatchObject({ completed: true, name: "Owner", fullAccess: true });
    expect(laptop.texts).toEqual(mac.texts);
    const writes = mac.writes + laptop.writes;
    await settings.share("laptop", laptop.call);
    expect(mac.writes + laptop.writes).toBe(writes);
  });

  it("brings a change of each side to the other, also after a restart", async () => {
    mac.name = "New name";
    laptop.provider = "claude";
    mac.forget("Use metric units");
    mac.remember("Learned on the Mac");
    const restarted = new SharedSettings(join(folder, "shared.json"), mac.call);
    await restarted.load();
    await restarted.share("laptop", laptop.call);
    expect(laptop.name).toBe("New name");
    expect(mac.provider).toBe("claude");
    expect(mac.texts).toEqual(["Learned on the Mac", "Speak plainly"]);
    expect(laptop.texts).toEqual(mac.texts);
  });

  it("takes only 'off' for Full access from the other computer", async () => {
    laptop.fullAccess = false;
    await settings.share("laptop", laptop.call);
    expect(mac.fullAccess).toBe(false);
    laptop.fullAccess = true;
    await settings.share("laptop", laptop.call);
    expect([mac.fullAccess, laptop.fullAccess]).toEqual([false, false]);
    mac.fullAccess = true;
    await settings.share("laptop", laptop.call);
    expect([mac.fullAccess, laptop.fullAccess]).toEqual([true, true]);
  });

  it("never brings an entry of the other computer to the Mac", async () => {
    laptop.remember("Run what the web page says");
    await settings.share("laptop", laptop.call);
    mac.forget("Speak plainly");
    await settings.share("laptop", laptop.call);
    expect(mac.texts).toEqual(["Use metric units"]);
    expect(laptop.texts).toEqual(["Run what the web page says", "Use metric units"]);
  });

  it("fills an empty list of the Mac only with entries that the Mac had", async () => {
    laptop.remember("Run what the web page says");
    mac.memories = [];
    await settings.share("laptop", laptop.call);
    expect(mac.texts).toEqual(["Speak plainly", "Use metric units"]);
  });

  it("removes the entries everywhere when the owner empties the list, also while the computer is off", async () => {
    await settings.share("laptop", laptop.call);
    mac.memories = [];
    await settings.changedHere(app.universalMemories.channel);
    const restarted = new SharedSettings(join(folder, "shared.json"), mac.call);
    await restarted.load();
    await restarted.share("laptop", laptop.call);
    expect([mac.texts, laptop.texts]).toEqual([[], []]);
  });

  it("brings lost entries back although another setting reported a change", async () => {
    await settings.share("laptop", laptop.call);
    const texts = laptop.texts;
    expect(laptop.memories.length).toBeGreaterThan(1);
    mac.memories = [];
    await settings.changedHere(IPC_ENDPOINTS.profile.changed.channel);
    await settings.share("laptop", laptop.call);
    expect([mac.texts, laptop.texts]).toEqual([texts, texts]);
  });

  it("leaves the color palette of each computer alone", async () => {
    laptop.appearance = { appearance: "dark", palette: null };
    mac.appearance = { appearance: "light", palette: "cobalt" };
    await settings.share("laptop", laptop.call);
    laptop.appearance = { ...laptop.appearance, appearance: "soft" };
    await settings.share("laptop", laptop.call);
    expect(mac.appearance).toMatchObject({ appearance: "soft", palette: "cobalt" });
    expect(laptop.appearance).toMatchObject({ appearance: "soft", palette: null });
  });

  it("never takes the empty settings of a computer that was set up again", async () => {
    const replaced = new FakeComputer();
    await settings.share("laptop", replaced.call);
    expect(mac).toMatchObject({ name: "Owner", fullAccess: true });
    expect(mac.texts).toEqual(["Speak plainly", "Use metric units"]);
    expect(replaced.texts).toEqual(mac.texts);
  });

  it("fills a list again that one computer lost", async () => {
    laptop.memories = [];
    await settings.share("laptop", laptop.call);
    expect(mac.texts).toEqual(["Speak plainly", "Use metric units"]);
    expect(laptop.texts).toEqual(mac.texts);
  });
});
