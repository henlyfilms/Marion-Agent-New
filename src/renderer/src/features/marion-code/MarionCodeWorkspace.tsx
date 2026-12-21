import { AppLogo } from "@marion/brand";
import { ArrowLeft, Button, CircleAlert, LoaderCircle, RefreshCw } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { appPort } from "../../app-port";
import { currentShortcut } from "../../keyboard-shortcut-preference";
import { usePlatform } from "../../platform";
import { runExternalSessionsRequest } from "../sessions/external-sessions-request";
import { externalSessionsPort } from "../sessions/sessions-port";
import { useSettings } from "../settings/settings-context";
import { runWorkspaceShortcut } from "../window/workspace-shortcuts";
import { useMarionCode } from "./marion-code-context";
import { keepFocusOutOfHiddenFrame } from "./marion-code-focus";
import {
  type DragStrip,
  decodeFrameMessage,
  embeddedFrameUrl,
  type FrameShortcutChord,
  type HostAppearance,
  type HostToMarionCodeMessage,
  isSafeExternalUrl,
  messageForReadyFrame,
  type PhoneFrameHost,
  parseFrameOrigin,
  type WindowControlsSpace,
  windowControlsSpace,
} from "./marion-code-frame";

const FRAME_READY_TIMEOUT_MS = 30_000;

function frameChord(chord: FrameShortcutChord): FrameShortcutChord {
  return { code: chord.code, ctrl: chord.ctrl, alt: chord.alt, shift: chord.shift, meta: chord.meta };
}
const MIN_TITLE_STRIP_HEIGHT = 36;

interface CardPlace {
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

function placeInWindow(element: HTMLElement): CardPlace {
  let left = element.clientLeft;
  let top = element.clientTop;
  let current: Element | null = element;
  while (current instanceof HTMLElement) {
    left += current.offsetLeft;
    top += current.offsetTop;
    current = current.offsetParent;
  }
  return { left, top, width: element.clientWidth };
}

function phoneFrameHost(): PhoneFrameHost | null {
  if (typeof document === "undefined" || document.documentElement.dataset.marionPhone === undefined) return null;
  return { protocol: window.location.protocol, hostname: window.location.hostname, port: window.location.port };
}

function openOnPhone(url: string): void {
  window.open(url, "_blank", "noopener,noreferrer");
}

function readHostAppearance(): HostAppearance {
  if (typeof document === "undefined") return "dark";
  if (document.documentElement.dataset.marionColorScheme !== "light") return "dark";
  return document.documentElement.dataset.marionTone === "soft" ? "soft" : "light";
}

export function MarionCodeWorkspace(props: { simpleMode?: boolean | undefined }) {
  const { t, errorMessage } = useText();
  const marionCode = useMarionCode();
  const settings = useSettings();
  const platform = usePlatform();
  const phoneHost = phoneFrameHost();
  const [iframeElement, setIframeElement] = createSignal<HTMLIFrameElement>();
  const [frameReadyCount, setFrameReadyCount] = createSignal(0);
  const [frameStalled, setFrameStalled] = createSignal(false);
  const [cardElement, setCardElement] = createSignal<HTMLDivElement>();
  const [buttonsProbe, setButtonsProbe] = createSignal<HTMLDivElement>();
  const [card, setCard] = createSignal<CardPlace>({ left: 0, top: 0, width: 0 });
  const [controlsSpace, setControlsSpace] = createSignal<WindowControlsSpace>({ left: 0, right: 0, height: 0 });
  const [dragStrip, setDragStrip] = createSignal<DragStrip | null>(null);
  const frameReady = () => frameReadyCount() > 0;
  const [appearance, setAppearance] = createSignal<HostAppearance>(readHostAppearance());
  const [frameUrl, setFrameUrl] = createSignal<string | null>(null);
  let frameUrlTargetSeq: number | null = null;

  const expectedOrigin = createMemo(() => parseFrameOrigin(marionCode.status().url, phoneHost));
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
      setDragStrip(null);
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
    () => [cardElement(), buttonsProbe(), marionCode.open()] as const,
    ([element, probe]) => {
      if (!element || !probe) return;
      const measure = () => {
        const place = placeInWindow(element);
        const space = getComputedStyle(probe);
        setCard(place);
        setControlsSpace(
          windowControlsSpace({
            card: { left: place.left, right: place.left + place.width, top: place.top },
            windowWidth: window.innerWidth,
            buttonsEnd: Number.parseFloat(space.width) || 0,
            buttonsCenter: Number.parseFloat(space.height) || 0,
            mirrored: document.documentElement.dir === "rtl",
          }),
        );
      };
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      observer.observe(probe);
      return () => observer.disconnect();
    },
  );

  createEffect(
    () => [frameReadyCount(), controlsSpace(), expectedOrigin()] as const,
    ([ready, controls, origin]) => {
      if (!ready || !origin) return;
      postToFrame({ type: "marion-code:set-window-controls", controls });
    },
  );

  createEffect(
    () => [frameReadyCount(), currentShortcut("toggleMarionCode"), expectedOrigin()] as const,
    ([ready, chord, origin]) => {
      if (!ready || !origin) return;
      postToFrame({ type: "marion-code:set-toggle-shortcut", shortcut: frameChord(chord) });
    },
  );

  createEffect(
    () =>
      [
        frameReadyCount(),
        currentShortcut("showShortcuts"),
        currentShortcut("newAgent"),
        platform.appInfo()?.platform,
        expectedOrigin(),
      ] as const,
    ([ready, showShortcuts, newAgent, hostPlatform, origin]) => {
      if (!ready || !origin) return;
      const mac =
        hostPlatform === undefined ? navigator.platform.toLowerCase().includes("mac") : hostPlatform === "darwin";
      postToFrame({
        type: "marion-code:set-host-shortcuts",
        shortcuts: [
          { command: "openSettings", shortcut: { code: "Comma", ctrl: !mac, alt: false, shift: false, meta: mac } },
          { command: "showShortcuts", shortcut: frameChord(showShortcuts) },
          { command: "newAgent", shortcut: frameChord(newAgent) },
        ],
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

  createEffect(iframeElement, (frame) =>
    frame ? keepFocusOutOfHiddenFrame(frame, () => untrack(marionCode.open)) : undefined,
  );

  createEffect(
    () => [marionCode.open(), frameReadyCount(), expectedOrigin()] as const,
    ([open, ready, origin]) => {
      if (!ready || !origin) return;
      postToFrame({ type: "marion-code:set-shown", shown: open });
      if (open) postToFrame({ type: "marion-code:focus" });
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
          if (phoneHost)
            postToFrame({ type: "marion-code:phone-project-hint", text: t("app.marionCode.phoneProjectHint") });
          return;
        }
        case "marion-code:drag-gaps": {
          setDragStrip(message.strip);
          return;
        }
        case "marion-code:toggle-host": {
          marionCode.toggleMarionCode();
          return;
        }
        case "marion-code:host-shortcut": {
          if (message.command === "openSettings") settings.openAppSettings();
          else runWorkspaceShortcut(message.command);
          return;
        }
        case "marion-code:open-external": {
          if (!isSafeExternalUrl(message.url)) return;
          if (phoneHost === null) void appPort().openUrl(message.url);
          else openOnPhone(message.url);
          return;
        }
        case "marion-code:external-sessions-request": {
          const { requestId, request } = message;
          void runExternalSessionsRequest(externalSessionsPort(), request)
            .then((value) => {
              postToFrame({ type: "marion-code:external-sessions-result", requestId, ok: true, value });
            })
            .catch((error: unknown) => {
              postToFrame({
                type: "marion-code:external-sessions-result",
                requestId,
                ok: false,
                error: errorMessage(error, t("app.sessions.error")),
              });
            });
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
          phoneHost,
        })
      : null;
    frameUrlTargetSeq = url && target ? target.seq : null;
    setFrameUrl(url);
  });

  const liveStrip = () => (frameReady() ? dragStrip() : null);
  const dragHeight = () => liveStrip()?.height ?? MIN_TITLE_STRIP_HEIGHT;
  const dragGaps = () => liveStrip()?.gaps ?? [{ left: 0, width: card().width }];

  return (
    <Show when={marionCode.everOpened()}>
      <section
        class={[
          "marion-code-surface",
          {
            "marion-code-surface-simple": props.simpleMode === true,
            "marion-code-surface-darwin": phoneHost === null && platform.appInfo()?.platform === "darwin",
            "marion-code-surface-phone": phoneHost !== null,
          },
        ]}
        data-open={marionCode.open() ? "true" : "false"}
        inert={!marionCode.open()}
        aria-hidden={marionCode.open() ? undefined : "true"}
        aria-label={t("app.marionCode.title")}
      >
        <div ref={setButtonsProbe} class="marion-code-window-buttons" aria-hidden="true" />
        <div ref={setCardElement} class="marion-code-card">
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

          <Show when={!frameReady()}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              class="marion-code-return"
              onClick={marionCode.closeMarionCode}
            >
              <ArrowLeft class="marion-code-return-arrow" aria-hidden="true" />
              <AppLogo variant="production" class="marion-code-return-logo" />
              <span>{t("app.marionCode.backToAgent")}</span>
            </Button>
          </Show>
        </div>
      </section>
      <Show when={marionCode.open()}>
        <div class="marion-code-drag-strip" aria-hidden="true">
          <div class="marion-code-drag-gap" style={{ left: "0", top: "0", width: "100%", height: `${card().top}px` }} />
          <For each={dragGaps()}>
            {(gap) => (
              <div
                class="marion-code-drag-gap"
                style={{
                  left: `${card().left + gap.left}px`,
                  top: `${card().top}px`,
                  width: `${gap.width}px`,
                  height: `${dragHeight()}px`,
                }}
              />
            )}
          </For>
        </div>
      </Show>
    </Show>
  );
}
