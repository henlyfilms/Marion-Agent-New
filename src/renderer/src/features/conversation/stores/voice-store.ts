import {
  DEFAULT_VOICE_MODEL_ID,
  VOICE_AUDIO_LIMITS,
  VOICE_MODELS,
  VOICE_STREAM_LIMITS,
  type VoiceModelId,
} from "@marion/contracts/ipc";
import { dictationRemainder, joinDictation } from "@marion/ui/features/conversation/dictation-editing";
import { VOICE_LIMIT_WARNING_SECONDS } from "@marion/ui/features/conversation/VoiceRecordingMorph";
import { currentText } from "@marion/ui/text";
import {
  appendVoiceTranscript,
  encodePcm16,
  recordingToSamples,
  recordingToWav,
  startVoiceMeter as startLevelMeter,
} from "@marion/ui/voice-recording";
import { onCleanup } from "solid-js";
import { unlockCompletionSound } from "../../../completion-sound";
import { playVoiceLimitStop, playVoiceLimitWarning } from "../../../voice-limit-sound";
import { forgetDictatedMessage, noteDictatedMessage, stopSpokenReply } from "../../speech/speech-replies";
import { EMPTY_DRAFT } from "../composer-draft";
import { composerDraftKey } from "../conversation-keys";
import { conversationRuntime } from "../conversation-runtime";
import type { ComposerDraft, ConversationProps, ConversationTarget, VoiceLiveTranscript } from "../conversation-types";
import {
  captureFailure,
  type DictationFailure,
  type DictationTarget,
  dictationFailureKey,
  type HeldDictation,
  NoSpeechDetected,
  prepareFailure,
  transcriptionFailure,
  type VoiceFailureNotice,
} from "../dictation-failure";
import { requestVoiceInputStream } from "../voice-input-device";
import { voiceCaptureError, voiceTranscriptionError } from "../voice-status";
import { conversationOwnerId } from "./composer-store";

const LIVE_TRANSCRIPT_INTERVAL_MS = 1_000;
const STREAM_INTERVAL_MS = 250;

export { VOICE_LEVEL_COUNT } from "@marion/ui/voice-recording";

export interface VoiceCloudStream {
  streamId: string;
  sentSamples: number;
  stopTranscript: () => void;
}

interface VoiceSubmitHooks {
  saveEdit: (
    draftOverride?: ComposerDraft,
    target?: ConversationTarget & { deliveryId: string; originalAttachmentIds: string[] },
    submittedSnapshot?: ComposerDraft,
  ) => Promise<boolean>;
  submit: (
    draftOverride?: ComposerDraft,
    targetOverride?: ConversationTarget,
    submittedSnapshot?: ComposerDraft,
  ) => Promise<boolean>;
  restoreTranscript: (target: ConversationTarget, transcript: string) => void;
}

type VoiceStoreProps = {
  agent: Pick<NonNullable<ConversationProps["agent"]>, "id"> | undefined;
  channel?: Pick<NonNullable<ConversationProps["channel"]>, "id"> | undefined;
  server: Pick<NonNullable<ConversationProps["server"]>, "id"> | undefined;
};

export interface VoiceStoreDeps {
  props: VoiceStoreProps;
  resources: {
    voiceSubmitRequest:
      | undefined
      | {
          agentId: string;
          serverId: string;
          draft: ComposerDraft;
          queuedEdit: { deliveryId: string; originalAttachmentIds: string[] } | undefined;
        };
    voiceDisposed: boolean;
    voiceRequestGeneration: number;
    voiceHeld: HeldDictation | undefined;
    voiceRecorder: Pick<MediaRecorder, "state" | "stop"> | undefined;
    voiceStream: { getTracks(): Array<Pick<MediaStreamTrack, "stop">> } | undefined;
    voiceRecordingTimer: ReturnType<typeof setTimeout> | undefined;
    voiceElapsedTimer: ReturnType<typeof setInterval> | undefined;
    voiceChunks: Blob[];
    voiceLiveRequest: Promise<void> | undefined;
    voiceCloudStream: VoiceCloudStream | undefined;
    voiceMeterStop: (() => void) | undefined;
    voiceAgentId: string | undefined;
    voiceServerId: string | undefined;
    voiceThreadSend: boolean;
    voiceCommitted?: string;
  };
  voicePhase: () => "idle" | "preparing" | "requesting" | "recording" | "transcribing";
  setVoicePhase: (phase: "idle" | "preparing" | "requesting" | "recording" | "transcribing") => void;
  setVoiceModelProgress: (progress: number | null) => void;
  voiceElapsedSeconds: () => number;
  setVoiceElapsedSeconds: (seconds: number) => void;
  setVoiceLiveTranscript: (transcript: VoiceLiveTranscript | null) => void;
  voiceThreadKey: () => string | undefined;
  setVoiceThreadKey: (key: string | undefined) => void;
  setVoiceRecordingTarget?: (target: ConversationTarget | null) => void;
  setVoiceLevels: (levels: number[]) => void;
  drafts: () => Record<string, ComposerDraft>;
  setDrafts: (update: (current: Record<string, ComposerDraft>) => Record<string, ComposerDraft>) => void;
  setComposerError: (error: string | null, targetOverride?: ConversationTarget) => void;
  setComposerFocusRequest: (update: (current: number) => number) => void;
  clearConversationError: (target: ConversationTarget) => void;
  setConversationError: (target: ConversationTarget, message: string) => void;
  voiceFailure: () => VoiceFailureNotice | null;
  setVoiceFailure: (notice: VoiceFailureNotice | null) => void;
  platform: () => string | undefined;
  viewIsMounted: () => boolean;
  setVoiceLimitReached?: (target: ConversationTarget, reached: boolean) => void;
  offerVoiceLanguageChoice?: (target: ConversationTarget) => void;
  hooks: VoiceSubmitHooks;
  thread?: VoiceThreadHooks;
  recovery?: DictationRecoveryHooks;
}

export interface DictationEnded {
  target: ConversationTarget;
  draftBefore: string;
  draftAfter: string;
  transcript: string;
}

interface DictationRecoveryHooks {
  cancelled: (ended: DictationEnded) => void;
  stopped: (ended: DictationEnded) => void;
}

interface VoiceThreadHooks {
  openDraftKey: () => string | undefined;
  besideDraftKey?: () => string | undefined;
  appendTranscript: (key: string, text: string) => void;
  send: (key: string) => Promise<void>;
  reportError: (message: string) => void;
  reportLimit: () => void;
}

export function createVoiceStore(deps: VoiceStoreDeps) {
  const { resources } = deps;
  let preparingModelId: VoiceModelId | null = null;
  let stoppedAtLimit = false;
  let usesDefaultParakeet = false;
  let live: Omit<VoiceLiveTranscript, "committed"> | null = null;

  function publishLive(next: Omit<VoiceLiveTranscript, "committed"> | null): void {
    live = next;
    deps.setVoiceLiveTranscript(next && { ...next, committed: resources.voiceCommitted ?? "" });
  }

  function settleIdle(): void {
    resources.voiceCommitted = "";
    publishLive(null);
    deps.setVoiceRecordingTarget?.(null);
    deps.setVoiceThreadKey(undefined);
    deps.setVoicePhase("idle");
  }

  function commitLiveDictation(text: string): void {
    const phase = deps.voicePhase();
    if (!live || live.threadKey !== undefined || (phase !== "recording" && phase !== "transcribing")) return;
    resources.voiceCommitted = joinDictation(resources.voiceCommitted ?? "", text);
    publishLive(live);
  }

  function failureMessage(failure: DictationFailure, detail: string): string {
    const key = dictationFailureKey(failure);
    return key ? currentText().t(key) : detail;
  }

  function showFailure(target: DictationTarget, failure: DictationFailure, detail: string, held: boolean): void {
    deps.setVoiceFailure({
      target,
      message: failureMessage(failure, detail),
      retryable: held && failure.retryable,
      held,
      action: failure.action,
      busy: false,
    });
  }

  function dropHeldDictation(): void {
    resources.voiceHeld = undefined;
    deps.setVoiceFailure(null);
  }

  function deliverTranscript(target: DictationTarget, text: string): void {
    const key = composerDraftKey(target);
    deps.clearConversationError(target);
    deps.setDrafts((current) => {
      const draft = current[key] ?? EMPTY_DRAFT;
      return { ...current, [key]: { ...draft, text: appendVoiceTranscript(draft.text, text) } };
    });
    if (conversationOwnerId(deps.props) === target.agentId && (deps.props.server?.id ?? "local") === target.serverId)
      deps.setComposerFocusRequest((current) => current + 1);
  }

  async function retryHeldDictation(notice = deps.voiceFailure()): Promise<void> {
    const held = resources.voiceHeld;
    if (!held || !notice?.retryable || notice.busy || deps.voicePhase() !== "idle") return;
    deps.setVoiceFailure({ ...notice, busy: true });
    try {
      const result = await conversationRuntime().voice.transcribe({ audio: held.audio });
      if (!result.text.trim()) throw new NoSpeechDetected(currentText().t("composer.voice.noSpeechDetected"));
      if (resources.voiceHeld !== held) return;
      dropHeldDictation();
      deliverTranscript(held.target, result.text);
    } catch (error) {
      if (resources.voiceHeld !== held) return;
      const failure = transcriptionFailure(error, held.engineFailures);
      resources.voiceHeld = {
        ...held,
        engineFailures: held.engineFailures + (failure.cause === "engineStopped" ? 1 : 0),
      };
      showFailure(held.target, failure, voiceTranscriptionError(error), true);
    }
  }

  function discardHeldDictation(): void {
    dropHeldDictation();
  }

  async function downloadVoiceModel(): Promise<void> {
    const notice = deps.voiceFailure();
    if (!notice || notice.busy) return;
    deps.setVoiceFailure({ ...notice, busy: true });
    try {
      const status = await conversationRuntime().voice.prepareModel();
      if (deps.voiceFailure()?.target !== notice.target) return;
      if (status.phase !== "ready") {
        const message = currentText().errorMessage(status.message, currentText().t("composer.voice.prepareFailed"));
        deps.setVoiceFailure({ ...notice, message, busy: false });
        return;
      }
      if (notice.held && resources.voiceHeld) void retryAfterDownload(notice);
      else deps.setVoiceFailure(null);
    } catch (error) {
      if (deps.voiceFailure()?.target !== notice.target) return;
      const message = currentText().errorMessage(error, currentText().t("composer.voice.prepareFailed"));
      deps.setVoiceFailure({ ...notice, message, busy: false });
    }
  }

  async function retryAfterDownload(notice: VoiceFailureNotice): Promise<void> {
    const ready = { ...notice, retryable: true, action: null, busy: false };
    deps.setVoiceFailure(ready);
    await retryHeldDictation(ready);
  }

  async function startVoiceRecording(threadKey?: string): Promise<void> {
    const agentId = conversationOwnerId(deps.props);
    const serverId = deps.props.server?.id ?? "local";
    if (!agentId || deps.voicePhase() !== "idle") return;
    deps.setVoiceThreadKey(threadKey);
    stopSpokenReply();
    unlockCompletionSound();
    const target = { agentId, serverId };
    const destination = { ...target, threadKey };
    const fail = (message: string, failure?: DictationFailure) => {
      if (threadKey !== undefined) deps.thread?.reportError(failure ? failureMessage(failure, message) : message);
      else if (failure) showFailure(target, failure, message, false);
      else deps.setConversationError(target, message);
    };
    const sessionActive = () => !resources.voiceDisposed && resources.voiceRequestGeneration === generation;
    if (threadKey === undefined) {
      deps.setVoiceLimitReached?.(target, false);
      deps.clearConversationError(target);
      deps.setComposerError(null);
    }
    dropHeldDictation();
    resources.voiceSubmitRequest = undefined;
    resources.voiceCommitted = "";
    const generation = ++resources.voiceRequestGeneration;
    deps.setVoiceRecordingTarget?.(target);
    deps.setVoicePhase("preparing");
    deps.setVoiceModelProgress(null);
    let stream: MediaStream | undefined;
    let cloud: VoiceCloudStream | undefined;
    try {
      const voice = conversationRuntime().voice;
      let livePreview = true;
      let streamed = false;
      const [, modelStatus] = await Promise.all([
        Promise.all([voice.getSettings(), voice.getServer()]).then(([settings, server]) => {
          preparingModelId = settings.modelId;
          const model = VOICE_MODELS.find((candidate) => candidate.id === settings.modelId);
          const own = server?.routes.dictation === true;
          livePreview = !own && (model?.livePreview ?? true);
          usesDefaultParakeet = !own && !settings.saved && settings.modelId === DEFAULT_VOICE_MODEL_ID;
          streamed = !own && model?.kind === "cloud" && model.provider === "elevenlabs";
        }),
        voice.prepareModel(),
      ]);
      if (!sessionActive()) return;
      if (modelStatus.phase !== "ready") {
        settleIdle();
        deps.setVoiceModelProgress(null);
        fail(
          currentText().errorMessage(modelStatus.message, currentText().t("composer.voice.prepareFailed")),
          prepareFailure(modelStatus.message),
        );
        return;
      }
      deps.setVoicePhase("requesting");
      deps.setVoiceModelProgress(null);
      stream = await requestVoiceInputStream();
      if (!sessionActive()) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      cloud = streamed ? await openCloudStream(destination, fail, sessionActive, generation) : undefined;
      if (streamed && !cloud) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      const recorder = new MediaRecorder(stream);
      resources.voiceStream = stream;
      resources.voiceRecorder = recorder;
      resources.voiceAgentId = agentId;
      resources.voiceServerId = serverId;
      resources.voiceThreadSend = false;
      resources.voiceChunks = [];
      publishLive(null);
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size === 0 || resources.voiceRecorder !== recorder) return;
        resources.voiceChunks.push(event.data);
        if (livePreview && recorder.state === "recording" && !resources.voiceLiveRequest) {
          const request = cloud ? streamNewAudio(recorder, cloud) : refreshLiveTranscript(recorder, destination);
          resources.voiceLiveRequest = request.finally(() => {
            resources.voiceLiveRequest = undefined;
          });
        }
      });
      recorder.addEventListener("stop", () => {
        if (resources.voiceRecorder === recorder) void finishVoiceRecording(recorder.mimeType);
      });
      recorder.start(cloud ? STREAM_INTERVAL_MS : LIVE_TRANSCRIPT_INTERVAL_MS);
      startVoiceMeter(stream);
      startVoiceElapsedTimer();
      deps.setVoicePhase("recording");
      resources.voiceRecordingTimer = setTimeout(stopVoiceRecordingAtLimit, VOICE_AUDIO_LIMITS.maximumSeconds * 1_000);
    } catch (error) {
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        if (resources.voiceStream === stream) {
          resources.voiceStream = undefined;
          resources.voiceRecorder = undefined;
        }
      }
      if (cloud && resources.voiceCloudStream === cloud) cancelCloudStream();
      if (resources.voiceRequestGeneration === generation) {
        settleIdle();
        deps.setVoiceModelProgress(null);
      }
      fail(voiceCaptureError(error), captureFailure(error, deps.platform()));
    }
  }

  async function openCloudStream(
    destination: Omit<VoiceLiveTranscript, "text">,
    fail: (message: string) => void,
    sessionActive: () => boolean,
    generation: number,
  ): Promise<VoiceCloudStream | undefined> {
    const voice = conversationRuntime().voice;
    let streamId: string;
    try {
      ({ streamId } = await voice.startStream());
    } catch (error) {
      if (resources.voiceRequestGeneration === generation) settleIdle();
      fail(voiceTranscriptionError(error));
      return undefined;
    }
    if (!sessionActive()) {
      void voice.cancelStream({ streamId }).catch(() => {});
      return undefined;
    }
    const stopTranscript = voice.onStreamTranscript((event) => {
      if (event.streamId === streamId && !resources.voiceDisposed && resources.voiceCloudStream?.streamId === streamId)
        publishLive({ ...destination, text: event.text.trim() });
    });
    const cloud = { streamId, sentSamples: 0, stopTranscript };
    resources.voiceCloudStream = cloud;
    return cloud;
  }

  async function sendCloudAudio(cloud: VoiceCloudStream, samples: Float32Array): Promise<void> {
    const pcm = encodePcm16(samples.subarray(cloud.sentSamples));
    cloud.sentSamples = Math.max(cloud.sentSamples, samples.length);
    const voice = conversationRuntime().voice;
    for (let offset = 0; offset < pcm.byteLength; offset += VOICE_STREAM_LIMITS.maximumChunkBytes)
      await voice.appendStream({
        streamId: cloud.streamId,
        pcm: pcm.slice(offset, offset + VOICE_STREAM_LIMITS.maximumChunkBytes),
      });
  }

  async function streamNewAudio(recorder: MediaRecorder, cloud: VoiceCloudStream): Promise<void> {
    let samples: Float32Array;
    try {
      samples = await recordingToSamples(new Blob(resources.voiceChunks, { type: recorder.mimeType }));
    } catch {
      return;
    }
    try {
      await sendCloudAudio(cloud, samples);
    } catch {
      if (resources.voiceRecorder === recorder) stopVoiceRecording();
    }
  }

  function cancelCloudStream(): void {
    const cloud = resources.voiceCloudStream;
    if (!cloud) return;
    resources.voiceCloudStream = undefined;
    cloud.stopTranscript();
    void conversationRuntime()
      .voice.cancelStream({ streamId: cloud.streamId })
      .catch(() => {});
  }

  const removeVoiceModelListener = conversationRuntime().voice.onModelStatus((status) => {
    if (deps.voicePhase() !== "preparing" || status.modelId !== preparingModelId || status.phase !== "downloading")
      return;
    deps.setVoiceModelProgress(status.progress);
  });
  onCleanup(removeVoiceModelListener);

  function stopVoiceRecording(): void {
    if (deps.voicePhase() !== "recording" || !resources.voiceRecorder) return;
    deps.setVoicePhase("transcribing");
    stopVoiceElapsedTimer();
    if (resources.voiceRecordingTimer) clearTimeout(resources.voiceRecordingTimer);
    resources.voiceRecordingTimer = undefined;
    resources.voiceRecorder.stop();
    stopVoiceStream();
  }

  function stopVoiceRecordingAndSend(): void {
    if (deps.voicePhase() !== "recording" || deps.voiceThreadKey() === undefined) return;
    resources.voiceThreadSend = true;
    stopVoiceRecording();
  }

  function stopVoiceRecordingAtLimit(): void {
    if (deps.voicePhase() !== "recording" || !resources.voiceRecorder) return;
    playVoiceLimitStop();
    stoppedAtLimit = true;
    stopVoiceRecording();
  }

  function cancelVoiceRecording(): void {
    const phase = deps.voicePhase();
    const recorder = resources.voiceRecorder;
    if (phase === "preparing" || phase === "requesting") {
      resources.voiceRequestGeneration += 1;
      stopVoiceStream();
      cancelCloudStream();
      deps.setVoiceModelProgress(null);
      settleIdle();
      return;
    }
    if (phase !== "recording" || !recorder) return;
    const ended = cancelledDictation();
    stopVoiceElapsedTimer();
    if (resources.voiceRecordingTimer) clearTimeout(resources.voiceRecordingTimer);
    resources.voiceRecordingTimer = undefined;
    resources.voiceRecorder = undefined;
    resources.voiceAgentId = undefined;
    resources.voiceServerId = undefined;
    resources.voiceThreadSend = false;
    resources.voiceChunks = [];
    resources.voiceSubmitRequest = undefined;
    recorder.stop();
    stopVoiceStream();
    cancelCloudStream();
    settleIdle();
    if (ended) deps.recovery?.cancelled(ended);
  }

  function cancelledDictation(): DictationEnded | null {
    const agentId = resources.voiceAgentId;
    const serverId = resources.voiceServerId;
    if (!agentId || !serverId || deps.voiceThreadKey() !== undefined) return null;
    const target = { agentId, serverId };
    const text = (deps.drafts()[composerDraftKey(target)] ?? EMPTY_DRAFT).text;
    const transcript =
      live && live.threadKey === undefined ? dictationRemainder(live.text, resources.voiceCommitted ?? "") : "";
    return { target, draftBefore: text, draftAfter: text, transcript };
  }

  function startVoiceMeter(stream: MediaStream): void {
    resources.voiceMeterStop?.();
    const stop = startLevelMeter(stream, deps.setVoiceLevels);
    if (!stop) return;
    resources.voiceMeterStop = () => {
      stop();
      resources.voiceMeterStop = undefined;
    };
  }

  async function refreshLiveTranscript(
    recorder: MediaRecorder,
    destination: Omit<VoiceLiveTranscript, "text">,
  ): Promise<void> {
    try {
      const audio = await recordingToWav(new Blob(resources.voiceChunks, { type: recorder.mimeType }));
      const result = await conversationRuntime().voice.transcribe({ audio });
      if (resources.voiceRecorder === recorder && !resources.voiceDisposed)
        publishLive({ ...destination, text: result.text.trim() });
    } catch {}
  }

  async function finishVoiceRecording(mimeType: string): Promise<void> {
    const targetAgentId = resources.voiceAgentId;
    const targetServerId = resources.voiceServerId;
    const threadKey = deps.voiceThreadKey();
    const sendThread = resources.voiceThreadSend;
    const chunks = resources.voiceChunks;
    const submitRequest = resources.voiceSubmitRequest;
    const atLimit = stoppedAtLimit;
    const committed = resources.voiceCommitted ?? "";
    stoppedAtLimit = false;
    const offerLanguageChoice = usesDefaultParakeet;
    usesDefaultParakeet = false;
    const cloud = resources.voiceCloudStream;
    resources.voiceCloudStream = undefined;
    resources.voiceRecorder = undefined;
    resources.voiceAgentId = undefined;
    resources.voiceServerId = undefined;
    resources.voiceThreadSend = false;
    resources.voiceChunks = [];
    resources.voiceSubmitRequest = undefined;
    stopVoiceElapsedTimer();
    if (resources.voiceRecordingTimer) clearTimeout(resources.voiceRecordingTimer);
    resources.voiceRecordingTimer = undefined;
    stopVoiceStream();
    if (!targetAgentId || !targetServerId || resources.voiceDisposed) {
      if (!resources.voiceDisposed) deps.setVoiceRecordingTarget?.(null);
      if (cloud) {
        cloud.stopTranscript();
        void conversationRuntime()
          .voice.cancelStream({ streamId: cloud.streamId })
          .catch(() => {});
      }
      return;
    }
    let heldAudio: Uint8Array | undefined;
    try {
      await resources.voiceLiveRequest;
      const voice = conversationRuntime().voice;
      let result: { text: string };
      if (cloud) {
        try {
          if (chunks.length > 0)
            await sendCloudAudio(cloud, await recordingToSamples(new Blob(chunks, { type: mimeType })));
        } catch (error) {
          void voice.cancelStream({ streamId: cloud.streamId }).catch(() => {});
          throw error;
        }
        result = await voice.finishStream({ streamId: cloud.streamId });
      } else {
        if (chunks.length === 0) throw new Error(currentText().t("composer.voice.noSpeechRecorded"));
        heldAudio = await recordingToWav(new Blob(chunks, { type: mimeType }));
        result = await voice.transcribe({ audio: heldAudio });
      }
      if (!result.text.trim()) throw new NoSpeechDetected(currentText().t("composer.voice.noSpeechDetected"));
      if (resources.voiceDisposed) return;
      if (threadKey !== undefined) {
        deps.thread?.appendTranscript(threadKey, result.text);
        if (atLimit) deps.thread?.reportLimit();
        if (sendThread) await deps.thread?.send(threadKey);
        return;
      }
      const recordingTarget = { agentId: targetAgentId, serverId: targetServerId };
      deps.clearConversationError(recordingTarget);
      const draft = submitRequest?.draft ?? deps.drafts()[composerDraftKey(recordingTarget)] ?? EMPTY_DRAFT;
      const remainder = dictationRemainder(result.text, committed);
      const transcribedDraft = { ...draft, text: appendVoiceTranscript(draft.text, remainder) };
      const spokenReply = true;
      const inChannel = (agentId: string) => ({ channel: deps.props.channel?.id === agentId });
      if (submitRequest) {
        const target = { agentId: submitRequest.agentId, serverId: submitRequest.serverId };
        if (spokenReply) noteDictatedMessage(target, result.text, inChannel(target.agentId));
        let delivered: boolean;
        if (submitRequest.queuedEdit) {
          delivered = await deps.hooks.saveEdit(
            transcribedDraft,
            {
              ...target,
              ...submitRequest.queuedEdit,
            },
            submitRequest.draft,
          );
        } else {
          delivered = await deps.hooks.submit(transcribedDraft, target, submitRequest.draft);
        }
        if (!delivered) {
          if (spokenReply) forgetDictatedMessage(target);
          deps.hooks.restoreTranscript(target, remainder);
        }
      } else {
        if (spokenReply) noteDictatedMessage(recordingTarget, result.text, inChannel(targetAgentId));
        const key = composerDraftKey(recordingTarget);
        deps.setDrafts((current) => ({ ...current, [key]: transcribedDraft }));
        if (remainder)
          deps.recovery?.stopped({
            target: recordingTarget,
            draftBefore: draft.text,
            draftAfter: transcribedDraft.text,
            transcript: remainder,
          });
        if (atLimit) deps.setVoiceLimitReached?.(recordingTarget, true);
        if (
          conversationOwnerId(deps.props) === targetAgentId &&
          (deps.props.server?.id ?? "local") === targetServerId
        ) {
          deps.setComposerFocusRequest((current) => current + 1);
        }
      }
      if (offerLanguageChoice) deps.offerVoiceLanguageChoice?.(recordingTarget);
    } catch (error) {
      if (!resources.voiceDisposed && threadKey !== undefined) deps.thread?.reportError(voiceTranscriptionError(error));
      else if (!resources.voiceDisposed) {
        const target = { agentId: targetAgentId, serverId: targetServerId };
        const failure = transcriptionFailure(error, 0);
        if (heldAudio && !cloud)
          resources.voiceHeld = {
            audio: heldAudio,
            target,
            engineFailures: failure.cause === "engineStopped" ? 1 : 0,
          };
        showFailure(target, failure, voiceTranscriptionError(error), Boolean(heldAudio && !cloud));
      }
    } finally {
      cloud?.stopTranscript();
      if (!resources.voiceDisposed) settleIdle();
    }
  }

  function stopVoiceStream(): void {
    for (const track of resources.voiceStream?.getTracks() ?? []) track.stop();
    resources.voiceStream = undefined;
    resources.voiceMeterStop?.();
  }

  function startVoiceElapsedTimer(): void {
    stopVoiceElapsedTimer();
    const startedAt = Date.now();
    let warned = false;
    deps.setVoiceElapsedSeconds(0);
    resources.voiceElapsedTimer = setInterval(() => {
      const elapsed = Math.min(VOICE_AUDIO_LIMITS.maximumSeconds, Math.floor((Date.now() - startedAt) / 1_000));
      deps.setVoiceElapsedSeconds(elapsed);
      if (!warned && elapsed >= VOICE_AUDIO_LIMITS.maximumSeconds - VOICE_LIMIT_WARNING_SECONDS) {
        warned = true;
        playVoiceLimitWarning();
      }
    }, 250);
  }

  function stopVoiceElapsedTimer(): void {
    if (resources.voiceElapsedTimer) clearInterval(resources.voiceElapsedTimer);
    resources.voiceElapsedTimer = undefined;
  }

  return {
    retryHeldDictation,
    discardHeldDictation,
    dismissVoiceFailure: dropHeldDictation,
    downloadVoiceModel,
    startVoiceRecording,
    stopVoiceRecording,
    stopVoiceRecordingAndSend,
    cancelVoiceRecording,
    commitLiveDictation,
    finishVoiceRecording,
    stopVoiceStream,
    cancelCloudStream,
    startVoiceElapsedTimer,
    stopVoiceElapsedTimer,
  };
}
