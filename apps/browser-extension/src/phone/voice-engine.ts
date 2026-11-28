import { VOICE_AUDIO_LIMITS } from "@openbot/contracts/ipc";
import { recordingToWav } from "@openbot/ui/voice-recording";

interface RecognitionAlternative {
  readonly transcript: string;
}

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: RecognitionAlternative;
}

interface RecognitionResultEvent extends Event {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResult };
}

interface RecognitionErrorEvent extends Event {
  readonly error: string;
}

interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type RecognitionConstructor = new () => Recognition;

declare global {
  interface Window {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  }
}

export class VoiceEngineError extends Error {
  constructor(readonly reason: "denied" | "unsupported" | "failed") {
    super(reason);
  }
}

export interface Listener {
  listen(onPartial: (text: string) => void): Promise<string>;
  cancel(): void;
}

const SPEECH_START_THRESHOLD = 0.035;
const SILENCE_END_MS = 1_400;
const NO_SPEECH_MS = 9_000;
const UTTERANCE_LIMIT_MS = Math.min(45_000, VOICE_AUDIO_LIMITS.maximumSeconds * 1_000);

function recognitionConstructor(): RecognitionConstructor | null {
  return window.SpeechRecognition ?? window.webkitSpeechRecognition ?? null;
}

export function browserRecognitionAvailable(): boolean {
  return recognitionConstructor() !== null;
}

export function microphoneAvailable(): boolean {
  return typeof navigator.mediaDevices?.getUserMedia === "function" && typeof MediaRecorder === "function";
}

export function createBrowserListener(lang: string): Listener {
  let active: Recognition | null = null;
  return {
    listen(onPartial) {
      const Constructor = recognitionConstructor();
      if (!Constructor) return Promise.reject(new VoiceEngineError("unsupported"));
      const recognition = new Constructor();
      active = recognition;
      recognition.lang = lang;
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      return new Promise<string>((resolve, reject) => {
        let finalText = "";
        let latest = "";
        let failure: VoiceEngineError | null = null;
        recognition.onresult = (event) => {
          let interim = "";
          for (let index = event.resultIndex; index < event.results.length; index += 1) {
            const result = event.results[index];
            const text = result?.[0]?.transcript ?? "";
            if (result?.isFinal) finalText += text;
            else interim += text;
          }
          latest = `${finalText}${interim}`.trim();
          onPartial(latest);
        };
        recognition.onerror = (event) => {
          if (event.error === "no-speech" || event.error === "aborted") return;
          failure = new VoiceEngineError(
            event.error === "not-allowed" || event.error === "service-not-allowed" ? "denied" : "failed",
          );
        };
        recognition.onend = () => {
          if (active === recognition) active = null;
          if (failure) reject(failure);
          else resolve((finalText || latest).trim());
        };
        try {
          recognition.start();
        } catch {
          active = null;
          reject(new VoiceEngineError("failed"));
        }
      });
    },
    cancel() {
      const recognition = active;
      active = null;
      if (!recognition) return;
      recognition.onresult = null;
      recognition.abort();
    },
  };
}

function loudness(analyser: AnalyserNode, buffer: Float32Array<ArrayBuffer>): number {
  analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (const sample of buffer) sum += sample * sample;
  return Math.sqrt(sum / buffer.length);
}

export function createHostListener(transcribe: (wav: Uint8Array) => Promise<string>): Listener {
  let cancelCurrent: (() => void) | null = null;
  return {
    async listen() {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      } catch (cause) {
        throw new VoiceEngineError(
          cause instanceof DOMException && cause.name === "NotAllowedError" ? "denied" : "unsupported",
        );
      }
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      context.createMediaStreamSource(stream).connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      });
      const stopped = new Promise<void>((resolve) =>
        recorder.addEventListener("stop", () => resolve(), { once: true }),
      );
      const release = () => {
        for (const track of stream.getTracks()) track.stop();
        void context.close().catch(() => undefined);
      };
      const heard = await new Promise<boolean>((resolve) => {
        const started = performance.now();
        let speechAt: number | null = null;
        let lastLoudAt = started;
        let finished = false;
        const end = (spoke: boolean) => {
          if (finished) return;
          finished = true;
          window.clearInterval(timer);
          cancelCurrent = null;
          if (recorder.state !== "inactive") recorder.stop();
          resolve(spoke);
        };
        cancelCurrent = () => end(false);
        const timer = window.setInterval(() => {
          const now = performance.now();
          if (loudness(analyser, buffer) > SPEECH_START_THRESHOLD) {
            speechAt ??= now;
            lastLoudAt = now;
          }
          if (speechAt === null && now - started > NO_SPEECH_MS) end(false);
          else if (speechAt !== null && now - lastLoudAt > SILENCE_END_MS) end(true);
          else if (now - started > UTTERANCE_LIMIT_MS) end(speechAt !== null);
        }, 100);
        recorder.start();
      });
      await stopped;
      release();
      if (!heard || chunks.length === 0) return "";
      const wav = await recordingToWav(new Blob(chunks, { type: recorder.mimeType }));
      return (await transcribe(wav)).trim();
    },
    cancel() {
      cancelCurrent?.();
    },
  };
}

export function unlockSpeech(): void {
  if (!("speechSynthesis" in window)) return;
  const silent = new SpeechSynthesisUtterance(" ");
  silent.volume = 0;
  window.speechSynthesis.speak(silent);
}

export function speak(text: string, lang: string): { done: Promise<void>; cancel: () => void } {
  if (!("speechSynthesis" in window) || !text.trim()) return { done: Promise.resolve(), cancel: () => undefined };
  const synth = window.speechSynthesis;
  synth.cancel();
  const parts = speechParts(text);
  let cancelled = false;
  const done = (async () => {
    for (const part of parts) {
      if (cancelled) return;
      await new Promise<void>((resolve) => {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.lang = lang;
        utterance.rate = 1.05;
        utterance.onend = () => resolve();
        utterance.onerror = () => resolve();
        synth.speak(utterance);
      });
    }
  })();
  return {
    done,
    cancel() {
      cancelled = true;
      synth.cancel();
    },
  };
}

const SPEECH_PART_LIMIT = 220;

function speechParts(text: string): string[] {
  const sentences = text.match(/[^.!?。！？\n]+[.!?。！？]*\s*/gu) ?? [text];
  const parts: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > SPEECH_PART_LIMIT) {
      parts.push(current.trim());
      current = "";
    }
    current += sentence;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function spokenText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/https?:\/\/\S+/gu, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gmu, "")
    .replace(/[*_~|]+/gu, "")
    .replace(/<[^>]+>/gu, " ")
    .replace(/[ \t]+/gu, " ")
    .replace(/\n{2,}/gu, "\n")
    .trim();
}
