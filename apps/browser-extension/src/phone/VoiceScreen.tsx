import type { ClientAgentSummary } from "@openbot/contracts/ipc";
import { Mic, X } from "@openbot/ui";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, onSettled, Show } from "solid-js";
import { avatarAgent } from "../agent-look";
import { isChatMessage, type Workspace } from "../workspace";
import {
  browserRecognitionAvailable,
  createBrowserListener,
  createHostListener,
  type Listener,
  microphoneAvailable,
  speak,
  spokenText,
  unlockSpeech,
  VoiceEngineError,
} from "./voice-engine";

type VoicePhase = "listening" | "waiting" | "speaking" | "paused";

const EMPTY_TURNS_BEFORE_PAUSE = 3;

interface VoiceScreenProps {
  workspace: Workspace;
  agent: ClientAgentSummary;
  onClose: () => void;
}

function replyAfterLastUserMessage(workspace: Workspace): { text: string; done: boolean } {
  const chat = workspace.state.chat;
  if (!chat) return { text: "", done: false };
  const messages = chat.messages.filter(isChatMessage);
  const lastUser = messages.findLastIndex((message) => message.author === "user");
  const replies = messages.slice(lastUser + 1).filter((message) => message.author !== "user");
  const text = replies
    .map((message) => message.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const done =
    replies.length > 0 &&
    chat.activeTurnId === null &&
    !chat.sending &&
    replies.every((message) => message.status !== "streaming");
  return { text, done };
}

async function holdScreenAwake(): Promise<(() => void) | null> {
  if (!("wakeLock" in navigator)) return null;
  try {
    const lock = await navigator.wakeLock.request("screen");
    return () => void lock.release().catch(() => undefined);
  } catch {
    return null;
  }
}

export function VoiceScreen(props: VoiceScreenProps) {
  const { t } = useText();
  const lang = navigator.language || "en-US";
  const [phase, setPhase] = createSignal<VoicePhase>("paused");
  const [heard, setHeard] = createSignal("");
  const [problem, setProblem] = createSignal<string | null>(null);
  const reply = createMemo(() => replyAfterLastUserMessage(props.workspace));
  const color = () => props.workspace.state.colors[props.agent.id];
  const hostListener = () => {
    const transcribe = props.workspace.transcribe;
    return transcribe && microphoneAvailable() ? createHostListener(transcribe) : null;
  };
  let listener: Listener | null = browserRecognitionAvailable() ? createBrowserListener(lang) : hostListener();
  let usingHost = !browserRecognitionAvailable();
  let speaking: { cancel: () => void } | null = null;
  let running = false;
  let closed = false;
  let releaseWake: (() => void) | null = null;
  let replyWaiter: ((text: string) => void) | null = null;

  createEffect(
    () => reply(),
    (current) => {
      if (current.done && replyWaiter) {
        const resolve = replyWaiter;
        replyWaiter = null;
        resolve(current.text);
      }
    },
  );

  function waitForReply(): Promise<string> {
    const current = reply();
    if (current.done) return Promise.resolve(current.text);
    return new Promise((resolve) => {
      replyWaiter = resolve;
    });
  }

  async function keepAwake() {
    if (releaseWake || closed) return;
    releaseWake = await holdScreenAwake();
  }

  function listenerFailed(error: unknown): boolean {
    const fallback =
      error instanceof VoiceEngineError && error.reason === "denied" && !usingHost ? hostListener() : null;
    if (fallback) {
      usingHost = true;
      listener = fallback;
      return true;
    }
    setProblem(
      error instanceof VoiceEngineError && error.reason === "denied"
        ? t("extension.phone.voice.denied")
        : error instanceof VoiceEngineError && error.reason === "unsupported"
          ? t("extension.phone.voice.unsupported")
          : t("extension.phone.voice.failed"),
    );
    return false;
  }

  async function loop() {
    if (running || closed) return;
    if (!listener) {
      setProblem(t("extension.phone.voice.unsupported"));
      return;
    }
    running = true;
    setProblem(null);
    void keepAwake();
    let emptyTurns = 0;
    try {
      while (!closed && running) {
        setPhase("listening");
        setHeard("");
        let text: string;
        try {
          text = await listener.listen(setHeard);
        } catch (error) {
          if (listenerFailed(error)) continue;
          break;
        }
        if (closed || !running) break;
        if (!text) {
          emptyTurns += 1;
          if (emptyTurns >= EMPTY_TURNS_BEFORE_PAUSE) break;
          continue;
        }
        emptyTurns = 0;
        setHeard(text);
        setPhase("waiting");
        await props.workspace.send(text);
        if (props.workspace.state.chat?.error) {
          setProblem(t("extension.phone.voice.sendFailed"));
          break;
        }
        const answer = await waitForReply();
        if (closed || !running) break;
        setPhase("speaking");
        const speech = speak(spokenText(answer), lang);
        speaking = speech;
        await speech.done;
        speaking = null;
      }
    } finally {
      running = false;
      if (!closed) setPhase("paused");
    }
  }

  function interrupt() {
    speaking?.cancel();
    speaking = null;
    listener?.cancel();
  }

  function tapCenter() {
    unlockSpeech();
    const current = phase();
    if (current === "speaking") {
      speaking?.cancel();
      return;
    }
    if (current === "listening") {
      running = false;
      listener?.cancel();
      return;
    }
    if (current === "paused") void loop();
  }

  function close() {
    closed = true;
    running = false;
    replyWaiter = null;
    interrupt();
    releaseWake?.();
    releaseWake = null;
    props.onClose();
  }

  onSettled(() => {
    unlockSpeech();
    void loop();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      releaseWake = null;
      void keepAwake();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  });
  onCleanup(() => {
    closed = true;
    interrupt();
    releaseWake?.();
  });

  const status = () => {
    const current = phase();
    if (current === "listening") return t("extension.phone.voice.listening");
    if (current === "waiting") return t("extension.phone.voice.waiting", { name: props.agent.name });
    if (current === "speaking") return t("extension.phone.voice.speaking", { name: props.agent.name });
    return t("extension.phone.voice.paused");
  };
  const hint = () => {
    const current = phase();
    if (current === "speaking") return t("extension.phone.voice.tapToSkip");
    if (current === "paused") return t("extension.phone.voice.tapToTalk");
    return "";
  };

  return (
    <section class="pv-voice" aria-label={t("extension.phone.voice.title", { name: props.agent.name })}>
      <header class="pv-voice-top">
        <span class="pv-voice-name" dir="auto">
          {props.agent.name}
        </span>
        <button type="button" class="pv-voice-end" onClick={close}>
          <X size={18} aria-hidden="true" />
          {t("extension.phone.voice.stop")}
        </button>
      </header>
      <div class="pv-voice-body">
        <button
          type="button"
          class="pv-voice-orb"
          data-phase={phase()}
          aria-label={hint() || status()}
          onClick={tapCenter}
        >
          <AgentAvatar
            agent={avatarAgent(props.agent, color())}
            motion={phase() === "speaking" ? "hover" : "idle"}
            style={{ width: "112px", height: "112px" }}
          />
          <Show when={phase() === "listening"}>
            <span class="pv-voice-mic">
              <Mic size={22} aria-hidden="true" />
            </span>
          </Show>
        </button>
        <p class="pv-voice-status" aria-live="polite">
          {status()}
        </p>
        <Show when={hint()}>{(text) => <p class="pv-voice-hint">{text()}</p>}</Show>
        <Show when={problem()}>{(text) => <p class="pv-voice-problem">{text()}</p>}</Show>
      </div>
      <div class="pv-voice-transcript">
        <Show when={heard()}>
          {(text) => (
            <p class="pv-voice-you" dir="auto">
              <strong>{t("extension.phone.voice.you")}</strong> {text()}
            </p>
          )}
        </Show>
        <Show when={phase() !== "listening" && reply().text}>
          {(text) => (
            <p class="pv-voice-reply" dir="auto">
              {spokenText(text())}
            </p>
          )}
        </Show>
      </div>
    </section>
  );
}
