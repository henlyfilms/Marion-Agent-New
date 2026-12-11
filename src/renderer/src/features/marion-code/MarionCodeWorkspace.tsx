import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { ArrowLeft, Button, CircleAlert, LoaderCircle, RefreshCw, SquareTerminal } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { appPort } from "../../app-port";
import { currentShortcut } from "../../keyboard-shortcut-preference";
import { usePlatform } from "../../platform";
import { useMarionCode } from "./marion-code-context";

type HostAppearance = "light" | "soft" | "dark";

const FRAME_READY_TIMEOUT_MS = 30_000;

function readHostAppearance(): HostAppearance {
  if (typeof document === "undefined") return "dark";
  if (document.documentElement.dataset.marionColorScheme !== "light") return "dark";
  return document.documentElement.dataset.marionTone === "soft" ? "soft" : "light";
}

function parseLoopbackOrigin(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

type HostToMarionCodeMessage =
  | { readonly type: "marion-code:set-theme"; readonly appearance: HostAppearance }
  | { readonly type: "marion-code:open-workspace"; readonly workspaceRoot: string }
  | { readonly type: "marion-code:pick-folder-result"; readonly requestId: string; readonly path: string | null }
  | { readonly type: "marion-code:focus" }
  | {
      readonly type: "marion-code:set-toggle-shortcut";
      readonly shortcut: {
        readonly code: string;
        readonly ctrl: boolean;
        readonly alt: boolean;
        readonly shift: boolean;
        readonly meta: boolean;
      };
    };

type MarionCodeToHostMessage =
  | { readonly type: "marion-code:ready" }
  | { readonly type: "marion-code:toggle-host" }
  | { readonly type: "marion-code:open-external"; readonly url: string }
  | { readonly type: "marion-code:pick-folder"; readonly requestId: string; readonly initialPath?: string };

function decodeFrameMessage(value: unknown): MarionCodeToHostMessage | null {
  if (!isDynamicRecord(value)) return null;
  const type = typeof value.type === "string" ? value.type : undefined;
  if (type === "marion-code:ready") return { type: "marion-code:ready" };
  if (type === "marion-code:toggle-host") return { type: "marion-code:toggle-host" };
  if (type === "marion-code:open-external") {
    return typeof value.url === "string" ? { type: "marion-code:open-external", url: value.url } : null;
  }
  if (type === "marion-code:pick-folder") {
    if (typeof value.requestId !== "string" || value.requestId.length === 0) return null;
    return typeof value.initialPath === "string"
      ? { type: "marion-code:pick-folder", requestId: value.requestId, initialPath: value.initialPath }
      : { type: "marion-code:pick-folder", requestId: value.requestId };
  }
  return null;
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

  const expectedOrigin = createMemo(() => parseLoopbackOrigin(marionCode.status().url));

  const postToFrame = (message: HostToMarionCodeMessage) => {
    const frame = iframeElement();
    const origin = expectedOrigin();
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
    () => [frameReady(), marionCode.workspaceSeq(), marionCode.pendingWorkspace(), expectedOrigin()] as const,
    ([ready, , pending, origin]) => {
      if (!ready || !pending || !origin) return;
      const folder = marionCode.consumePendingWorkspace();
      if (!folder) return;
      postToFrame({ type: "marion-code:open-workspace", workspaceRoot: folder });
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
      const frame = iframeElement();
      const origin = expectedOrigin();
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

  const readyUrl = () => {
    const status = marionCode.status();
    return status.state === "ready" ? status.url : null;
  };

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
            onClick={marionCode.closeMarionCode}
          >
            <ArrowLeft aria-hidden="true" />
            <span>{t("app.marionCode.backToAgent")}</span>
          </Button>
        </header>
        <div class="marion-code-card">
          <Show when={readyUrl()}>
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

          <Show when={marionCode.status().state === "error" || (frameStalled() && !frameReady())}>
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
              marionCode.status().state !== "error" &&
              !frameStalled() &&
              (marionCode.status().state === "starting" ||
                marionCode.status().state === "stopped" ||
                (marionCode.status().state === "ready" && !frameReady()))
            }
          >
            <div class="marion-code-status" aria-live="polite">
              <div class="marion-code-status-card">
                <div class="marion-code-status-badge">
                  <SquareTerminal class="marion-code-status-icon" aria-hidden="true" />
                  <LoaderCircle class="marion-code-spinner" aria-hidden="true" />
                </div>
                <h2 class="marion-code-status-title">{t("app.marionCode.starting")}</h2>
                <p class="marion-code-status-body">{t("app.marionCode.startingDetail")}</p>
              </div>
            </div>
          </Show>
        </div>
      </section>
    </Show>
  );
}
