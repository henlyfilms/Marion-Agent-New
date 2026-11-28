import { Button } from "@openbot/ui";
import { ComposerNotice } from "@openbot/ui/features/conversation/ComposerNotice";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import type { VoiceFailureNotice } from "./dictation-failure";

interface VoiceFailureCardProps {
  notice: VoiceFailureNotice;
  onRetry: () => void;
  onDiscard: () => void;
  onDismiss: () => void;
  onDownloadModel: () => void;
  onOpenMicrophoneSettings: () => void;
}

export function VoiceFailureCard(props: VoiceFailureCardProps) {
  const { t } = useText();
  const body = () =>
    props.notice.held ? t("composer.voice.kept", { reason: props.notice.message }) : props.notice.message;
  return (
    <ComposerNotice
      tone="danger"
      body={body()}
      onDismiss={props.notice.held ? undefined : props.onDismiss}
      action={
        <span class="voice-failure-actions">
          <Show when={props.notice.action === "openMicrophoneSettings"}>
            <Button type="button" size="sm" variant="outline" onClick={() => props.onOpenMicrophoneSettings()}>
              {t("composer.voice.openMicrophoneSettings")}
            </Button>
          </Show>
          <Show when={props.notice.action === "downloadModel"}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              loading={props.notice.busy}
              onClick={() => props.onDownloadModel()}
            >
              {t("composer.voice.downloadModel")}
            </Button>
          </Show>
          <Show when={props.notice.held && props.notice.retryable}>
            <Button
              type="button"
              size="sm"
              aria-label={t("composer.voice.retryLabel")}
              loading={props.notice.busy && props.notice.action === null}
              disabled={props.notice.busy}
              onClick={() => props.onRetry()}
            >
              {t("composer.voice.retry")}
            </Button>
          </Show>
          <Show when={props.notice.held}>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={t("composer.voice.discardLabel")}
              disabled={props.notice.busy}
              onClick={() => props.onDiscard()}
            >
              {t("composer.voice.discard")}
            </Button>
          </Show>
        </span>
      }
    />
  );
}
