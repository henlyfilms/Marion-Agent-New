import { Button, Pause, Play, Square, Undo2, X } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createEffect, createSignal, Show } from "solid-js";
import type { BrowserTeachBarProps } from "./browser-full-view-types";

function elapsedLabel(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function BrowserTeachBar(props: BrowserTeachBarProps) {
  const { t } = useText();
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => props.startedAt,
    (startedAt) => {
      if (startedAt === null) return;
      setNow(Date.now());
      const timer = window.setInterval(() => setNow(Date.now()), 1000);
      return () => window.clearInterval(timer);
    },
  );
  const [pausedAt, setPausedAt] = createSignal<number | null>(null);
  createEffect(
    () => props.paused === true,
    (paused) => {
      setPausedAt(paused ? Date.now() : null);
    },
  );
  const shownTime = (startedAt: number) => (pausedAt() ?? now()) - startedAt - (props.pausedMs ?? 0);
  const status = () => {
    if (props.limit === "steps") return t("browser.teach.limitSteps");
    if (props.limit === "time") return t("browser.teach.limitTime");
    if (props.paused) return t("browser.teach.paused");
    return t("browser.teach.recording", { name: props.agentName });
  };
  const closeLabel = () => (props.startedAt === null ? t("common.close") : t("browser.teach.discard"));
  return (
    <div class="browser-teach-bar" role="status" data-recording={props.startedAt === null ? undefined : ""}>
      <Show
        when={props.startedAt}
        fallback={
          <>
            <span class="browser-teach-text">
              {t("browser.teach.intro", { name: props.agentName })}
              <Show when={props.macUnavailable}>
                <span class="browser-teach-note">{t("browser.teach.macUnavailable")}</span>
              </Show>
              <Show when={props.onStartMac}>
                <span class="browser-teach-note">{t("browser.teach.macHint")}</span>
              </Show>
            </span>
            <Show when={props.onStartMac}>
              {(startMac) => (
                <Button variant="outline" size="sm" disabled={props.pending} onClick={() => startMac()()}>
                  {t("browser.teach.startMac")}
                </Button>
              )}
            </Show>
            <Button variant="destructive" size="sm" loading={props.pending} onClick={() => props.onStart()}>
              <span class="browser-teach-dot" aria-hidden="true" />
              {t("browser.teach.start")}
            </Button>
          </>
        }
      >
        {(startedAt) => (
          <>
            <span class={{ "browser-teach-text": true, "browser-teach-limit": Boolean(props.limit) }}>{status()}</span>
            <Show when={props.steps !== undefined}>
              <span class="browser-teach-count">{t("browser.teach.stepCount", { count: props.steps ?? 0 })}</span>
            </Show>
            <Show when={(props.gaps ?? 0) > 0}>
              <span class="browser-teach-gap" role="alert">
                {t("browser.teach.gap")}
              </span>
            </Show>
            <Show when={props.onUndo}>
              {(undo) => (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("browser.teach.undo")}
                  title={t("browser.teach.undo")}
                  disabled={props.pending || !props.steps}
                  onClick={() => undo()()}
                >
                  <Undo2 aria-hidden="true" />
                </Button>
              )}
            </Show>
            <Show when={props.onPause && props.onResume && !props.limit}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={props.paused ? t("browser.teach.resume") : t("browser.teach.pause")}
                title={props.paused ? t("browser.teach.resume") : t("browser.teach.pause")}
                disabled={props.pending}
                onClick={() => (props.paused ? props.onResume?.() : props.onPause?.())}
              >
                <Show when={props.paused} fallback={<Pause aria-hidden="true" />}>
                  <Play aria-hidden="true" />
                </Show>
              </Button>
            </Show>
            <Button
              variant="destructive"
              size="sm"
              class="browser-teach-stop"
              aria-label={t("browser.teach.stop")}
              title={t("browser.teach.stop")}
              loading={props.pending}
              onClick={() => props.onSave()}
            >
              <Square aria-hidden="true" />
              <span aria-hidden="true">{elapsedLabel(shownTime(startedAt()))}</span>
            </Button>
          </>
        )}
      </Show>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={closeLabel()}
        title={closeLabel()}
        disabled={props.pending}
        onClick={() => props.onClose()}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
