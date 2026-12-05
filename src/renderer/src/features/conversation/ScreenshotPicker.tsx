import { type RecentScreenshot, type RecentScreenshotList, SCREENSHOT_LIMITS } from "@marion/contracts/ipc";
import { Button, ChevronLeft, Dialog, History, IconButton, Image, Kbd, X } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createEffect, createStore, For, flush, Show } from "solid-js";
import { recentScreenshotIndex, type ScreenshotPickerMode, trappedTabIndex } from "./screenshot-picker-keys";
import type { ScreenshotsPort } from "./screenshots-port";

interface ScreenshotPickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  port: ScreenshotsPort;
  shortcutLabel: string;
  isShortcut: (event: KeyboardEvent) => boolean;
  onAttach: (name: string) => Promise<void>;
}

const TABBABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

interface PickerState {
  mode: ScreenshotPickerMode;
  list: RecentScreenshotList | null;
  loading: boolean;
  error: string | null;
  attaching: string | null;
}

export function ScreenshotPicker(props: ScreenshotPickerProps) {
  const { t, format, errorMessage } = useText();
  const [state, setState] = createStore<PickerState>({
    mode: "recent",
    list: null,
    loading: false,
    error: null,
    attaching: null,
  });
  let content: HTMLDivElement | undefined;
  let backButton: HTMLElement | undefined;
  let historyButton: HTMLElement | undefined;
  let request = 0;

  function focusModeControl(mode: ScreenshotPickerMode): void {
    const control = mode === "all" ? backButton : historyButton;
    const target = control?.isConnected ? control : content;
    target?.focus({ preventScroll: true });
  }

  function switchMode(mode: ScreenshotPickerMode): void {
    void load(mode);
    flush();
    focusModeControl(mode);
  }

  function trapTab(event: KeyboardEvent): void {
    if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || !content) return;
    const tabbable = Array.from(content.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR));
    const active = content.ownerDocument.activeElement;
    const next = trappedTabIndex(
      tabbable.length,
      active instanceof HTMLElement ? tabbable.indexOf(active) : -1,
      event.shiftKey,
    );
    event.preventDefault();
    event.stopPropagation();
    (next === null ? content : tabbable[next])?.focus({ preventScroll: true });
  }

  function attachContent(element: HTMLDivElement): void {
    content = element;
    element.addEventListener("keydown", trapTab, true);
  }

  async function load(mode: ScreenshotPickerMode): Promise<void> {
    const current = ++request;
    setState((draft) => {
      draft.mode = mode;
      draft.loading = true;
      draft.error = null;
    });
    try {
      const list = await props.port.listRecent({
        limit: mode === "recent" ? SCREENSHOT_LIMITS.recent : SCREENSHOT_LIMITS.list,
      });
      if (current !== request) return;
      setState((draft) => {
        draft.list = list;
      });
    } catch (error) {
      if (current !== request) return;
      setState((draft) => {
        draft.error = errorMessage(error, t("composer.screenshots.loadFailed"));
      });
    } finally {
      if (current === request)
        setState((draft) => {
          draft.loading = false;
        });
    }
  }

  createEffect(
    () => props.open,
    (open) => {
      request += 1;
      if (!open) return;
      setState((draft) => {
        draft.list = null;
        draft.attaching = null;
      });
      void load("recent");
    },
  );

  const screenshots = (): readonly RecentScreenshot[] => state.list?.screenshots ?? [];

  async function attach(screenshot: RecentScreenshot | undefined): Promise<void> {
    if (!screenshot || state.attaching !== null) return;
    setState((draft) => {
      draft.attaching = screenshot.name;
      draft.error = null;
    });
    try {
      await props.onAttach(screenshot.name);
      props.onOpenChange(false);
    } catch (error) {
      setState((draft) => {
        draft.error = errorMessage(error, t("composer.screenshots.attachFailed"));
      });
    } finally {
      setState((draft) => {
        draft.attaching = null;
      });
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.repeat || event.isComposing) return;
    if (props.isShortcut(event)) {
      event.preventDefault();
      props.onOpenChange(false);
      return;
    }
    const index = recentScreenshotIndex(event, state.mode, event.target === content);
    if (index === null) return;
    event.preventDefault();
    void attach(screenshots()[index]);
  }

  const emptyText = () => {
    const list = state.list;
    if (!list) return "";
    if (!list.available) return t("composer.screenshots.macOnly");
    return t("composer.screenshots.empty", { folder: list.folderName });
  };

  const hint = () =>
    state.mode === "recent"
      ? t("composer.screenshots.recentHint")
      : t("composer.screenshots.allHint", {
          count: String(screenshots().length),
          folder: state.list?.folderName ?? "",
        });

  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay class="agent-memories-overlay" />
        <Dialog.Content
          ref={attachContent}
          class="agent-memories-modal screenshot-picker"
          data-mode={state.mode}
          tabindex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            content?.focus({ preventScroll: true });
          }}
          onKeyDown={handleKeyDown}
        >
          <header class="agent-memories-header">
            <div class="screenshot-picker-heading">
              <Show when={state.mode === "all"}>
                <IconButton
                  ref={(element: HTMLButtonElement) => {
                    backButton = element;
                  }}
                  label={t("composer.screenshots.back")}
                  variant="ghost"
                  onClick={() => switchMode("recent")}
                >
                  <ChevronLeft />
                </IconButton>
              </Show>
              <div class="agent-memories-heading">
                <Dialog.Title>
                  {state.mode === "recent" ? t("composer.screenshots.title") : t("composer.screenshots.allTitle")}
                </Dialog.Title>
                <Dialog.Description class="screenshot-picker-hint">{hint()}</Dialog.Description>
              </div>
            </div>
            <div class="agent-memories-header-actions">
              <Show when={state.mode === "recent" && state.list?.available}>
                <Button
                  variant="outline"
                  size="sm"
                  class="screenshot-picker-history-btn"
                  ref={(element: HTMLButtonElement) => {
                    historyButton = element;
                  }}
                  onClick={() => switchMode("all")}
                >
                  <History aria-hidden="true" />
                  <span>{t("composer.screenshots.browseAll")}</span>
                </Button>
              </Show>
              <Kbd>{props.shortcutLabel}</Kbd>
              <IconButton
                label={t("composer.screenshots.close")}
                variant="ghost"
                onClick={() => props.onOpenChange(false)}
              >
                <X />
              </IconButton>
            </div>
          </header>
          <div class="agent-memories-body screenshot-picker-body">
            <Show when={state.error}>
              {(message) => (
                <p class="agent-memory-error" role="alert">
                  {message()}
                </p>
              )}
            </Show>
            <Show when={state.loading && screenshots().length === 0}>
              <p class="agent-memory-state" role="status">
                {t("composer.screenshots.loading")}
              </p>
            </Show>
            <Show when={!state.loading && !state.error && state.list && screenshots().length === 0}>
              <p class="agent-memory-state">{emptyText()}</p>
            </Show>
            <ul class="screenshot-picker-grid" data-mode={state.mode} aria-label={t("composer.screenshots.list")}>
              <For each={screenshots()}>
                {(screenshot, index) => (
                  <li>
                    <Button
                      variant="ghost"
                      class="screenshot-picker-tile"
                      aria-label={t("composer.screenshots.attach", { name: screenshot.name })}
                      title={screenshot.name}
                      disabled={state.attaching !== null}
                      loading={state.attaching === screenshot.name}
                      onClick={() => void attach(screenshot)}
                    >
                      <span class="screenshot-picker-frame">
                        <Show when={screenshot.thumbnailUrl} fallback={<Image aria-hidden="true" />}>
                          {(url) => <img src={url()} alt="" loading="lazy" decoding="async" />}
                        </Show>
                      </span>
                      <span class="screenshot-picker-meta">
                        <Show when={state.mode === "recent"}>
                          <Kbd>{format.number(index() + 1)}</Kbd>
                        </Show>
                        <span class="screenshot-picker-time">
                          {format.date(screenshot.modifiedAt, { dateStyle: "medium", timeStyle: "short" })}
                        </span>
                      </span>
                    </Button>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
