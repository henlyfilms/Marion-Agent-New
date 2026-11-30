import type { AgentApproval } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Dialog, Mic, MicOff, X } from "@marion/ui";
import type { AgentMessage, AgentProfile } from "@marion/ui/data";
import { AgentAvatar } from "@marion/ui/features/agents/AgentAvatar";
import { AgentPicker } from "@marion/ui/features/agents/AgentPicker";
import { StopIcon } from "@marion/ui/features/conversation/ConversationIcons";
import { ApprovalCard } from "@marion/ui/features/conversation/ConversationPrompts";
import type { VoicePhase } from "@marion/ui/features/conversation/VoicePill";
import { VoiceWaveform } from "@marion/ui/features/conversation/VoiceRecordingMorph";
import { useText } from "@marion/ui/text";
import { createMemo, Show } from "solid-js";
import { handsOffLines } from "./hands-off-lines";

export type HandsOffPhase = VoicePhase | "muted" | "approval";

const PHASE_LABELS: Record<HandsOffPhase, AppTextKey> = {
  starting: "conversation.voice.phase.starting",
  listening: "conversation.voice.phase.listening",
  muted: "conversation.voice.phase.muted",
  thinking: "conversation.voice.phase.thinking",
  speaking: "conversation.voice.phase.speaking",
  offline: "conversation.voice.phase.offline",
  approval: "conversation.handsOff.phase.approval",
};

const WAVE_LEVELS = 24;

export interface HandsOffApprovalView {
  approval: AgentApproval;
  agentName: string;
  more: number;
}

export interface HandsOffViewProps {
  agent: AgentProfile;
  agents: readonly AgentProfile[];
  onChangeLead: (agentId: string) => void;
  phase: VoicePhase;
  muted: boolean;
  levels: readonly number[];
  error: string | null;
  downloadProgress: number | null;
  messages: readonly AgentMessage[];
  approval: HandsOffApprovalView | null;
  onApprove: (approval: AgentApproval) => Promise<boolean>;
  onDecline: (approval: AgentApproval) => Promise<boolean>;
  onToggleMute: () => void;
  onInterrupt: () => void;
  onExit: () => void;
}

export function handsOffPhase(phase: VoicePhase, muted: boolean, approval: boolean): HandsOffPhase {
  if (approval) return "approval";
  if (phase === "listening" && muted) return "muted";
  return phase;
}

export function HandsOffView(props: HandsOffViewProps) {
  const { t } = useText();
  const lines = createMemo(() => handsOffLines(props.messages));
  const phase = () => handsOffPhase(props.phase, props.muted, props.approval !== null);
  const phaseLabel = () => {
    const progress = props.phase === "starting" ? props.downloadProgress : null;
    return progress === null ? t(PHASE_LABELS[phase()]) : t("conversation.voice.downloading", { progress });
  };
  const speaking = () => props.phase === "speaking";
  const waveLevels = () =>
    (props.phase === "listening" && !props.muted) || speaking() ? props.levels.slice(-WAVE_LEVELS) : [];
  const mood = () => {
    const current = phase();
    if (current === "approval") return "waiting";
    if (current === "thinking" || current === "starting") return "working";
    if (current === "speaking") return "responded";
    return "idle";
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open: boolean) => {
        if (!open) props.onExit();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay class="hands-off-overlay" />
        <Dialog.Content class="hands-off" data-phase={phase()}>
          <Dialog.Title class="sr-only">{t("conversation.handsOff.label", { name: props.agent.name })}</Dialog.Title>
          <Dialog.Description class="sr-only">
            {t("conversation.handsOff.description", { name: props.agent.name })}
          </Dialog.Description>
          <header class="hands-off-top">
            <AgentPicker
              agents={props.agents}
              value={props.agent.id}
              onChange={props.onChangeLead}
              label={t("conversation.handsOff.chooseLead")}
              triggerClass="hands-off-lead"
              triggerLabel={t("conversation.handsOff.chooseLead")}
            >
              <span class="hands-off-lead-label">{t("conversation.handsOff.lead")}</span>
              <span class="hands-off-lead-name">{props.agent.name}</span>
            </AgentPicker>
          </header>
          <div class="hands-off-stage">
            <Button
              variant="ghost"
              type="button"
              class="hands-off-avatar-button"
              aria-label={t("conversation.handsOff.stopSpeaking")}
              disabled={!speaking()}
              onClick={() => props.onInterrupt()}
            >
              <AgentAvatar agent={props.agent} mood={mood()} motion="idle" workingFaces class="hands-off-avatar" />
            </Button>
            <p class="hands-off-phase" aria-live="polite">
              {phaseLabel()}
            </p>
            <VoiceWaveform levels={waveLevels()} class="hands-off-waveform" />
            <p class="hands-off-hint" data-shown={speaking() ? "" : undefined}>
              {t("conversation.handsOff.tapToStop")}
            </p>
          </div>
          <Show
            when={props.approval}
            fallback={
              <div class="hands-off-lines">
                <Show
                  when={lines().owner !== null || lines().agent !== null}
                  fallback={
                    <p class="hands-off-empty">{t("conversation.handsOff.nothingYet", { name: props.agent.name })}</p>
                  }
                >
                  <Show when={lines().owner}>
                    {(text) => (
                      <figure class="hands-off-line" data-side="owner">
                        <figcaption class="hands-off-line-author">{t("conversation.handsOff.you")}</figcaption>
                        <p class="hands-off-line-text" dir="auto">
                          {text()}
                        </p>
                      </figure>
                    )}
                  </Show>
                  <Show when={lines().agent}>
                    {(text) => (
                      <figure class="hands-off-line" data-side="agent">
                        <figcaption class="hands-off-line-author">{props.agent.name}</figcaption>
                        <p class="hands-off-line-text" dir="auto">
                          {text()}
                        </p>
                      </figure>
                    )}
                  </Show>
                </Show>
              </div>
            }
          >
            {(view) => (
              <section
                class="hands-off-approval"
                aria-label={t("conversation.handsOff.approval.title", { name: view().agentName })}
              >
                <h2 class="hands-off-approval-title">
                  {t("conversation.handsOff.approval.title", { name: view().agentName })}
                </h2>
                <ApprovalCard
                  approval={view().approval}
                  agentName={view().agentName}
                  onApprove={() => props.onApprove(view().approval)}
                  onReject={() => props.onDecline(view().approval)}
                />
                <Show when={view().more > 0}>
                  <p class="hands-off-approval-more">
                    {t("conversation.handsOff.approval.more", { count: view().more })}
                  </p>
                </Show>
              </section>
            )}
          </Show>
          <Show when={props.error}>
            {(error) => (
              <p class="hands-off-error" role="alert">
                {error()}
              </p>
            )}
          </Show>
          <footer class="hands-off-controls">
            <Button
              variant={props.muted ? "default" : "secondary"}
              size="lg"
              type="button"
              class="hands-off-control"
              onClick={() => props.onToggleMute()}
            >
              <Show when={props.muted} fallback={<MicOff aria-hidden="true" />}>
                <Mic aria-hidden="true" />
              </Show>
              {t(props.muted ? "conversation.handsOff.unmute" : "conversation.handsOff.mute")}
            </Button>
            <Button
              variant="secondary"
              size="lg"
              type="button"
              class="hands-off-control"
              disabled={!speaking()}
              onClick={() => props.onInterrupt()}
            >
              <StopIcon />
              {t("conversation.handsOff.stopSpeaking")}
            </Button>
            <Button
              variant="destructive"
              size="lg"
              type="button"
              class="hands-off-control"
              aria-label={t("conversation.handsOff.exit")}
              onClick={() => props.onExit()}
            >
              <X aria-hidden="true" />
              {t("conversation.handsOff.exitShort")}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
