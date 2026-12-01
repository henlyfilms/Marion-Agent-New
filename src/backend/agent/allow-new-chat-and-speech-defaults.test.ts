import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentNewChatAllowed, DEFAULT_AGENT_DEFAULTS, DEFAULT_SPEECH_SETTINGS } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { SpeechPreferenceStore } from "../../main/speech-preference-store";

const tempDirs: string[] = [];

function createTempSpeechStore(): SpeechPreferenceStore {
  const dir = mkdtempSync(join(tmpdir(), "marion-speech-pref-"));
  tempDirs.push(dir);
  return new SpeechPreferenceStore(join(dir, "speech-preference.json"));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("allowNewChat defaults and Full Access auto-allow", () => {
  it("defaults allowNewChat to true in DEFAULT_AGENT_DEFAULTS", () => {
    expect(DEFAULT_AGENT_DEFAULTS.allowNewChat).toBe(true);
    expect(agentNewChatAllowed({}, DEFAULT_AGENT_DEFAULTS)).toBe(true);
  });

  it("allows start_new_chat when ownerFullAccess is true even if saved defaults have allowNewChat false", () => {
    const legacyDefaults = { ...DEFAULT_AGENT_DEFAULTS, allowNewChat: false };
    expect(agentNewChatAllowed({}, legacyDefaults, false)).toBe(false);
    expect(agentNewChatAllowed({}, legacyDefaults, true)).toBe(true);
  });

  it("respects explicit per-agent allowNewChat: false even when Full Access is enabled", () => {
    expect(agentNewChatAllowed({ allowNewChat: false }, DEFAULT_AGENT_DEFAULTS, true)).toBe(false);
    expect(agentNewChatAllowed({ allowNewChat: true }, { ...DEFAULT_AGENT_DEFAULTS, allowNewChat: false }, false)).toBe(
      true,
    );
  });
});

describe("SpeechPreferenceStore readReplies default", () => {
  it("defaults readReplies to false and keeps it false when updating other speech fields", async () => {
    expect(DEFAULT_SPEECH_SETTINGS.readReplies).toBe(false);
    const store = createTempSpeechStore();
    expect(store.get().readReplies).toBe(false);

    const updated = await Effect.runPromise(
      store.set({
        ...store.get(),
        speed: 1.25,
        codexLive: true,
      }),
    );
    expect(updated.readReplies).toBe(false);
    expect(updated.speed).toBe(1.25);
    expect(updated.codexLive).toBe(true);
  });
});
