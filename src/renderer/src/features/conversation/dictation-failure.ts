import type { AppTextKey } from "@openbot/i18n";
import { matchingSourceKeys } from "@openbot/i18n/source";
import { normalizeMessage } from "@openbot/user-errors/reference";

type DictationAction = "openMicrophoneSettings" | "downloadModel";

type DictationFailureCause =
  | "microphoneDenied"
  | "noMicrophone"
  | "microphoneBusy"
  | "modelMissing"
  | "setupRequired"
  | "noSpeech"
  | "engineStopped"
  | "busy"
  | "failed";

export interface DictationFailure {
  cause: DictationFailureCause;
  retryable: boolean;
  action: DictationAction | null;
}

const ENGINE_RETRY_LIMIT = 1;

export interface DictationTarget {
  agentId: string;
  serverId: string;
}

export interface HeldDictation {
  readonly audio: Uint8Array;
  readonly target: DictationTarget;
  readonly engineFailures: number;
}

export interface VoiceFailureNotice {
  target: DictationTarget;
  message: string;
  retryable: boolean;
  held: boolean;
  action: DictationAction | null;
  busy: boolean;
}

const MODEL_MISSING_KEYS = new Set([
  "error.voice.modelUnavailable",
  "error.voice.downloadFailed",
  "error.voice.downloadStopped",
]);

const SETUP_KEYS = new Set([
  "error.voice.prepareRequired",
  "error.voice.runtimeUnavailable",
  "error.voice.cloud.keyRequired",
  "error.voice.cloud.keyRejected",
  "error.voice.cloud.quotaExceeded",
  "error.voice.cloud.termsRequired",
  "error.voice.cloud.tooLong",
  "error.voice.cloud.streamEnded",
  "error.voice.server.routeOff",
  "error.voice.server.keyRefused",
  "error.voice.server.modelUnsupported",
]);

const BUSY_KEYS = new Set(["error.voice.cloud.rateLimited", "error.voice.transcriptionTimedOut"]);

export class NoSpeechDetected extends Error {
  override readonly name = "NoSpeechDetected";
}

export function captureFailure(error: unknown, platform: string | undefined): DictationFailure {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return {
      cause: "microphoneDenied",
      retryable: false,
      action: platform === "darwin" ? "openMicrophoneSettings" : null,
    };
  if (name === "NotFoundError") return { cause: "noMicrophone", retryable: false, action: null };
  if (name === "NotReadableError" || name === "AbortError")
    return { cause: "microphoneBusy", retryable: false, action: null };
  return { cause: "failed", retryable: false, action: null };
}

export function prepareFailure(message: string | null): DictationFailure {
  const failure = transcriptionFailure(new Error(message ?? ""), 0);
  return failure.cause === "setupRequired"
    ? failure
    : { cause: "modelMissing", retryable: false, action: "downloadModel" };
}

export function transcriptionFailure(error: unknown, engineFailures: number): DictationFailure {
  if (error instanceof NoSpeechDetected) return { cause: "noSpeech", retryable: true, action: null };
  const keys = matchingSourceKeys(normalizeMessage(error));
  if (keys.some((key) => MODEL_MISSING_KEYS.has(key)))
    return { cause: "modelMissing", retryable: false, action: "downloadModel" };
  if (keys.some((key) => SETUP_KEYS.has(key))) return { cause: "setupRequired", retryable: false, action: null };
  if (keys.some((key) => BUSY_KEYS.has(key))) return { cause: "busy", retryable: true, action: null };
  if (keys.includes("error.voice.engineStopped"))
    return { cause: "engineStopped", retryable: engineFailures < ENGINE_RETRY_LIMIT, action: null };
  return { cause: "failed", retryable: true, action: null };
}

export function dictationFailureKey(failure: DictationFailure): AppTextKey | null {
  switch (failure.cause) {
    case "microphoneDenied":
      return "composer.voice.blocked";
    case "noMicrophone":
      return "composer.voice.noMicrophone";
    case "microphoneBusy":
      return "composer.voice.microphoneUnavailable";
    case "modelMissing":
      return "composer.voice.modelMissing";
    case "noSpeech":
      return "composer.voice.noSpeechKept";
    case "engineStopped":
      return failure.retryable ? "composer.voice.engineStopped" : "composer.voice.engineStoppedAgain";
    default:
      return null;
  }
}
