import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerDraft, ConversationTarget, VoiceLiveTranscript } from "../conversation-types";
import { createVoiceStore, type DictationEnded, type VoiceStoreDeps } from "./voice-store";

vi.mock("../../speech/speech-replies", () => ({
  forgetDictatedMessage: () => {},
  noteDictatedMessage: () => {},
  stopSpokenReply: () => {},
}));
vi.mock("../voice-input-device", () => ({
  requestVoiceInputStream: async () => ({ getTracks: () => [{ stop: () => {} }] }),
}));
vi.mock("@marion/ui/voice-recording", async () => {
  const actual = await vi.importActual<typeof import("@marion/ui/voice-recording")>("@marion/ui/voice-recording");
  return {
    ...actual,
    recordingToWav: async () => new Uint8Array([1]),
    recordingToSamples: async () => new Float32Array(1),
    startVoiceMeter: () => null,
  };
});

class FakeRecorder {
  static last: FakeRecorder | undefined;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  private listeners = new Map<string, Array<(event: { data: Blob }) => void>>();
  constructor() {
    FakeRecorder.last = this;
  }
  addEventListener(type: string, listener: (event: { data: Blob }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  start(): void {
    this.state = "recording";
  }
  stop(): void {
    this.state = "inactive";
    for (const listener of this.listeners.get("stop") ?? []) listener({ data: new Blob() });
  }
  emitData(): void {
    for (const listener of this.listeners.get("dataavailable") ?? []) listener({ data: new Blob(["x"]) });
  }
}

interface VoiceTestState {
  phase: ReturnType<VoiceStoreDeps["voicePhase"]>;
  live: VoiceLiveTranscript | null;
  origin: ConversationTarget | null;
  threadKey: string | undefined;
  drafts: Record<string, ComposerDraft>;
  props: VoiceStoreDeps["props"];
  cancelled: DictationEnded[];
  stopped: DictationEnded[];
  phases: Array<{ phase: string; origin: ConversationTarget | null }>;
}

const chatA: ConversationTarget = { agentId: "agent-a", serverId: "local" };
const chatB: ConversationTarget = { agentId: "agent-b", serverId: "local" };

function setup(transcripts: string[]) {
  const pendingTranscripts = [...transcripts];
  const transcribe = vi.fn(async () => ({ text: pendingTranscripts.shift() ?? "" }));
  vi.stubGlobal("window", {
    marion: {
      voice: {
        getSettings: async () => ({ modelId: "parakeet-tdt-0.6b-v3", language: "auto", saved: true }),
        getServer: async () => null,
        prepareModel: async () => ({ phase: "ready" }),
        transcribe,
        onModelStatus: () => () => {},
      },
    },
  });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  const state: VoiceTestState = {
    phase: "idle",
    live: null,
    origin: null,
    threadKey: undefined,
    drafts: {},
    props: { agent: { id: chatA.agentId }, server: undefined },
    cancelled: [],
    stopped: [],
    phases: [],
  };

  const resources: VoiceStoreDeps["resources"] = {
    voiceSubmitRequest: undefined,
    voiceDisposed: false,
    voiceRequestGeneration: 0,
    voiceHeld: undefined,
    voiceRecorder: undefined,
    voiceStream: undefined,
    voiceRecordingTimer: undefined,
    voiceElapsedTimer: undefined,
    voiceChunks: [],
    voiceLiveRequest: undefined,
    voiceCloudStream: undefined,
    voiceMeterStop: undefined,
    voiceAgentId: undefined,
    voiceServerId: undefined,
    voiceThreadSend: false,
  };
  const store = createVoiceStore({
    props: state.props,
    resources,
    voicePhase: () => state.phase,
    setVoicePhase: (phase) => {
      state.phase = phase;
      state.phases.push({ phase, origin: state.origin });
    },
    setVoiceModelProgress: () => {},
    voiceElapsedSeconds: () => 0,
    setVoiceElapsedSeconds: () => {},
    setVoiceLiveTranscript: (live) => {
      state.live = live;
    },
    voiceThreadKey: () => state.threadKey,
    setVoiceThreadKey: (key) => {
      state.threadKey = key;
    },
    setVoiceRecordingTarget: (target) => {
      state.origin = target;
    },
    setVoiceLevels: () => {},
    drafts: () => state.drafts,
    setDrafts: (update) => {
      state.drafts = update(state.drafts);
    },
    setComposerError: () => {},
    setComposerFocusRequest: () => {},
    clearConversationError: () => {},
    setConversationError: () => {},
    voiceFailure: () => null,
    setVoiceFailure: () => {},
    platform: () => "darwin",
    viewIsMounted: () => true,
    hooks: { saveEdit: async () => true, submit: async () => true, restoreTranscript: () => {} },
    recovery: {
      cancelled: (ended) => state.cancelled.push(ended),
      stopped: (ended) => state.stopped.push(ended),
    },
  });
  return { state, store, resources, transcribe };
}

async function waitForPhase(state: { phase: string }, phase: string): Promise<void> {
  await vi.waitFor(() => expect(state.phase).toBe(phase));
}

describe("voice store dictation origin and recovery", () => {
  beforeEach(() => {
    FakeRecorder.last = undefined;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("binds every non-idle phase to the chat that started dictation", async () => {
    const { state, store } = setup(["hello", "hello there"]);
    state.drafts = { "agent-a": { ...emptyDraft(), text: "A:" } };
    void store.startVoiceRecording();
    expect(state.origin).toEqual(chatA);
    await waitForPhase(state, "recording");
    FakeRecorder.last?.emitData();
    await vi.waitFor(() => expect(state.live?.agentId).toBe("agent-a"));
    state.props.agent = { id: chatB.agentId };
    store.stopVoiceRecording();
    await waitForPhase(state, "idle");
    expect(
      state.phases.filter((entry) => entry.phase !== "idle").every((entry) => entry.origin?.agentId === "agent-a"),
    ).toBe(true);
    expect(state.origin).toBeNull();
    expect(Object.values(state.drafts).map((draft) => draft.text)).toEqual(["A: hello there"]);
    expect(state.drafts["agent-b"]).toBeUndefined();
  });

  it("appends only the words that were not committed during a pause", async () => {
    const { state, store } = setup(["buy milk", "buy milk and eggs"]);
    state.drafts = { "agent-a": { ...emptyDraft(), text: "Plan:" } };
    void store.startVoiceRecording();
    await waitForPhase(state, "recording");
    FakeRecorder.last?.emitData();
    await vi.waitFor(() => expect(state.live?.text).toBe("buy milk"));
    state.drafts = { "agent-a": { ...emptyDraft(), text: "Plan: buy milk" } };
    store.commitLiveDictation("buy milk");
    expect(state.live?.committed).toBe("buy milk");
    store.stopVoiceRecording();
    await waitForPhase(state, "idle");
    expect(state.drafts["agent-a"]?.text).toBe("Plan: buy milk and eggs");
    expect(state.stopped).toEqual([
      { target: chatA, draftBefore: "Plan: buy milk", draftAfter: "Plan: buy milk and eggs", transcript: "and eggs" },
    ]);
  });

  it("records a cancelled dictation with its pending words and drops late recognition events", async () => {
    let finishLate: ((value: { text: string }) => void) | undefined;
    const { state, store, transcribe } = setup(["call the vet"]);
    state.drafts = { "agent-a": { ...emptyDraft(), text: "Plan:" } };
    void store.startVoiceRecording();
    await waitForPhase(state, "recording");
    FakeRecorder.last?.emitData();
    await vi.waitFor(() => expect(state.live?.text).toBe("call the vet"));
    transcribe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishLate = resolve;
        }),
    );
    FakeRecorder.last?.emitData();
    await vi.waitFor(() => expect(finishLate).toBeDefined());
    store.cancelVoiceRecording();
    expect(state.phase).toBe("idle");
    expect(state.origin).toBeNull();
    expect(state.cancelled).toEqual([
      { target: chatA, draftBefore: "Plan:", draftAfter: "Plan:", transcript: "call the vet" },
    ]);
    finishLate?.({ text: "call the vet tomorrow" });
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setImmediate(resolve));
    expect(state.live).toBeNull();
    store.commitLiveDictation("call the vet");
    expect(state.live).toBeNull();
    expect(state.drafts["agent-a"]?.text).toBe("Plan:");
  });
});

function emptyDraft(): ComposerDraft {
  return { text: "", attachments: [], replyToMessageId: null };
}
