import { AppLogo } from "@marion/brand";
import { ArrowLeft, Button, CircleAlert, LoaderCircle, RefreshCw } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { appPort } from "../../app-port";
import { currentShortcut } from "../../keyboard-shortcut-preference";
import { usePlatform } from "../../platform";
import { useMarionCode } from "./marion-code-context";
import {
  decodeFrameMessage,
  embeddedFrameUrl,
  type HostAppearance,
  type HostToMarionCodeMessage,
  isSafeExternalUrl,
  messageForReadyFrame,
  parseLoopbackOrigin,
} from "./marion-code-frame";

const FRAME_READY_TIMEOUT_MS = 30_000;

function readHostAppearance(): HostAppearance {
  if (typeof document === "undefined") return "dark";
  if (document.documentElement.dataset.marionColorScheme !== "light") return "dark";
  return document.documentElement.dataset.marionTone === "soft" ? "soft" : "light";
}

export function MarionCodeWorkspace(props: { simpleMode?: boolean | undefined }) {
  const { t } = useText();
  const marionCode = useMarionCode();
  const platform = usePlatform();
  const [iframeElement, setIframeElement] = createSignal<HTMLIFrameElement>();
  const [frameReadyCount, setFrameReadyCount] = createSignal(0);
  const [frameStalled, setFrameStalled] = createSignal(false);
  const frameReady = () => frameReadyCount() > 0;
  const [appearance, setAppearance] = createSignal<HostAppearance>(readHostAppearance());
  const [frameUrl, setFrameUrl] = createSignal<string | null>(null);
  let frameUrlTargetSeq: number | null = null;

  const expectedOrigin = createMemo(() => parseLoopbackOrigin(marionCode.status().url));
  const readyServerUrl = () => {
    const status = marionCode.status();
    return status.state === "ready" ? status.url : null;
  };
  const serverUrlRefused = () => readyServerUrl() !== null && expectedOrigin() === null;

  const postToFrame = (message: HostToMarionCodeMessage) => {
    const frame = untrack(iframeElement);
    const origin = untrack(expectedOrigin);
    if (!frame?.contentWindow || !origin) return;
    frame.contentWindow.postMessage(message, origin);
  };

  if (typeof document !== "undefined") {
    const observer = new MutationObserver(() => {
      setAppearance(readHostAppearance());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-marion-color-scheme", "data-marion-tone"],
    });
    onCleanup(() => observer.disconnect());
  }

  createEffect(
    () => marionCode.status().url,
    () => {
      setFrameReadyCount(0);
      setFrameStalled(false);
    },
  );

  createEffect(
    () => [marionCode.status().state, frameReady(), iframeElement(), marionCode.status().url] as const,
    ([state, ready, frame]) => {
      if (state !== "ready" || ready || !frame) return;
      const timer = setTimeout(() => setFrameStalled(true), FRAME_READY_TIMEOUT_MS);
      return () => clearTimeout(timer);
    },
  );

  createEffect(
    () => [frameReadyCount(), appearance(), expectedOrigin()] as const,
    ([ready, nextAppearance, origin]) => {
      if (!ready || !origin) return;
      postToFrame({ type: "marion-code:set-theme", appearance: nextAppearance });
    },
  );

  createEffect(
    () => [frameReadyCount(), currentShortcut("toggleMarionCode"), expectedOrigin()] as const,
    ([ready, chord, origin]) => {
      if (!ready || !origin) return;
      postToFrame({
        type: "marion-code:set-toggle-shortcut",
        shortcut: { code: chord.code, ctrl: chord.ctrl, alt: chord.alt, shift: chord.shift, meta: chord.meta },
      });
    },
  );

  createEffect(
    () => [frameReady(), marionCode.pendingTarget()?.seq, expectedOrigin()] as const,
    ([ready, pendingSeq, origin]) => {
      if (!ready || pendingSeq === undefined || !origin) return;
      const target = marionCode.consumePendingTarget();
      if (!target) return;
      const message = messageForReadyFrame(target, frameUrlTargetSeq);
      frameUrlTargetSeq = null;
      if (message) postToFrame(message);
    },
  );

  createEffect(
    () => [marionCode.open(), frameReadyCount(), expectedOrigin()] as const,
    ([open, ready, origin]) => {
      if (!open || !ready || !origin) return;
      postToFrame({ type: "marion-code:focus" });
    },
  );

  if (typeof window !== "undefined") {
    const onMessage = (event: MessageEvent) => {
      const frame = untrack(iframeElement);
      const origin = untrack(expectedOrigin);
      if (!frame || !origin || event.source !== frame.contentWindow || event.origin !== origin) return;
      const message = decodeFrameMessage(event.data);
      if (!message) return;

      switch (message.type) {
        case "marion-code:ready": {
          setFrameStalled(false);
          setFrameReadyCount((count) => count + 1);
          return;
        }
        case "marion-code:toggle-host": {
          marionCode.toggleMarionCode();
          return;
        }
        case "marion-code:open-external": {
          if (isSafeExternalUrl(message.url)) {
            void appPort().openUrl(message.url);
          }
          return;
        }
        case "marion-code:pick-folder": {
          const requestId = message.requestId;
          void marionCode
            .pickFolder(message.initialPath)
            .then((picked) => {
              postToFrame({
                type: "marion-code:pick-folder-result",
                requestId,
                path: picked,
              });
            })
            .catch(() => {
              postToFrame({
                type: "marion-code:pick-folder-result",
                requestId,
                path: null,
              });
            });
          return;
        }
      }
    };
    window.addEventListener("message", onMessage);
    onCleanup(() => window.removeEventListener("message", onMessage));
  }

  createEffect(readyServerUrl, (serverUrl) => {
    const target = serverUrl ? untrack(marionCode.pendingTarget) : null;
    const url = serverUrl
      ? embeddedFrameUrl({
          serverUrl,
          appearance: untrack(appearance),
          hostOrigin: window.location.origin,
          target,
        })
      : null;
    frameUrlTargetSeq = url && target ? target.seq : null;
    setFrameUrl(url);
  });

  return (
    <Show when={marionCode.everOpened()}>
      <section
        class={[
          "marion-code-surface",
          {
            "marion-code-surface-simple": props.simpleMode === true,
            "marion-code-surface-darwin": platform.appInfo()?.platform === "darwin",
          },
        ]}
        data-open={marionCode.open() ? "true" : "false"}
        inert={!marionCode.open()}
        aria-hidden={marionCode.open() ? undefined : "true"}
        aria-label={t("app.marionCode.title")}
      >
        <header class="marion-code-topbar">
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="marion-code-return-button"
            data-quiet={frameReady() ? "" : undefined}
            onClick={marionCode.closeMarionCode}
          >
            <ArrowLeft class="marion-code-return-arrow" aria-hidden="true" />
            <AppLogo variant="production" class="marion-code-return-logo" />
            <span>{t("app.marionCode.backToAgent")}</span>
          </Button>
        </header>
        <div class="marion-code-card">
          <Show when={frameUrl()}>
            {(url) => (
              <iframe
                ref={setIframeElement}
                class="marion-code-frame"
                data-ready={frameReady() ? "true" : "false"}
                src={url()}
                title={t("app.marionCode.title")}
                allow="clipboard-read; clipboard-write; microphone"
              />
            )}
          </Show>

          <Show when={marionCode.status().state === "error" || serverUrlRefused() || (frameStalled() && !frameReady())}>
            <div class="marion-code-status" role="alert">
              <div class="marion-code-status-card">
                <CircleAlert class="marion-code-status-icon marion-code-status-icon-error" aria-hidden="true" />
                <h2 class="marion-code-status-title">{t("app.marionCode.errorTitle")}</h2>
                <p class="marion-code-status-body">
                  {marionCode.status().state === "error"
                    ? (marionCode.status().error ?? t("app.marionCode.errorFallback"))
                    : t("app.marionCode.frameStalled")}
                </p>
                <div class="marion-code-status-actions">
                  <Button type="button" variant="default" size="sm" onClick={() => void marionCode.restartMarionCode()}>
                    <RefreshCw aria-hidden="true" />
                    <span>{t("app.marionCode.restart")}</span>
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={marionCode.closeMarionCode}>
                    <ArrowLeft aria-hidden="true" />
                    <span>{t("app.marionCode.backToAgent")}</span>
                  </Button>
                </div>
              </div>
            </div>
          </Show>

          <Show
            when={
              marionCode.open() &&
              marionCode.status().state !== "error" &&
              !serverUrlRefused() &&
              !frameStalled() &&
              !frameReady()
            }
          >
            <div class="marion-code-status marion-code-status-quiet" aria-busy="true">
              <LoaderCircle class="marion-code-spinner" aria-label={t("app.marionCode.title")} />
            </div>
          </Show>
        </div>
      </section>
    </Show>
  );
}
