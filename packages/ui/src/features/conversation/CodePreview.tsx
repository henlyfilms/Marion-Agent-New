import {
  type ChatPreviewKind,
  chatHtmlPreviewDocument,
  mermaidMayLoadRemoteContent,
} from "@marion/contracts/chat-preview";
import { Button, buttonVariants, Dialog, DropdownMenu, Link2, Maximize2, SlidingTabs } from "@marion/ui";
import { prefersReducedMotion } from "@marion/ui/utils";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { ScrollEdges } from "../../components/ScrollEdges";
import { documentColorScheme } from "../../document-color-scheme";
import { useText } from "../../text";
import { CodeBlock } from "./CodeBlock";
import { CloseIcon } from "./ConversationIcons";
import { createSmoothHeightResize } from "./createSmoothHeightResize";
import type { MessageCodeBlock } from "./DataTable";
import { DiagramCanvas } from "./DiagramCanvas";
import { BACKDROP_IN, BACKDROP_OUT, IMAGE_FADE_IN, ZOOM_IN, ZOOM_OUT, ZOOM_OUT_DURATION } from "./lightbox-motion";
import { drawnMermaidDiagram, type MermaidDiagram, mermaidDiagram } from "./mermaid-diagram";
import { measurePreviewsWith, notePreviewLoading } from "./preview-loading";
import { decodedUrlComponent, safeBrowserUrl } from "./RichMessageText";

type DiagramState = { status: "drawing" } | MermaidDiagram;
type PreviewView = "preview" | "code";

export function CodePreview(props: {
  block: MessageCodeBlock;
  kind: ChatPreviewKind;
  streaming?: boolean;
  onOpenLink: (url: string) => void;
  remoteContent?: boolean | undefined;
}) {
  const { t } = useText();
  const [remoteAllowed, setRemoteAllowed] = createSignal(false);
  const remoteBlocked = () =>
    props.kind === "mermaid" &&
    props.remoteContent !== true &&
    !remoteAllowed() &&
    mermaidMayLoadRemoteContent(props.block.code);
  const drawnDiagram = () => drawnMermaidDiagram(props.block.code, documentColorScheme());
  const [view, setView] = createSignal<PreviewView>("preview");
  const [expanded, setExpanded] = createSignal(false);
  const [diagram, setDiagram] = createSignal<DiagramState>(
    untrack(() => (props.kind === "mermaid" && !props.streaming && !remoteBlocked() ? drawnDiagram() : undefined)) ?? {
      status: "drawing",
    },
  );
  const [diagramAttempt, setDiagramAttempt] = createSignal(0);
  untrack(() => {
    if (props.kind === "mermaid" && !props.streaming && !remoteBlocked() && diagram().status === "drawing")
      notePreviewLoading(mermaidDiagram(props.block.code, documentColorScheme()));
  });
  let diagramRun = 0;
  let card: HTMLElement | undefined;
  let expandButton: HTMLButtonElement | undefined;
  let resize: HTMLDivElement | undefined;
  let views: HTMLDivElement | undefined;

  createEffect(
    () => {
      diagramAttempt();
      return props.kind === "mermaid" && !props.streaming && !remoteBlocked()
        ? { source: props.block.code, scheme: documentColorScheme() }
        : null;
    },
    (drawn) => {
      const run = ++diagramRun;
      if (drawn === null) return;
      const ready = drawnMermaidDiagram(drawn.source, drawn.scheme);
      if (ready && ready.status !== "unavailable") {
        setDiagram(ready);
        return;
      }
      setDiagram({ status: "drawing" });
      void mermaidDiagram(drawn.source, drawn.scheme).then((result) => {
        if (run === diagramRun) setDiagram(result);
      });
    },
  );
  onSettled(() => () => {
    diagramRun += 1;
  });
  let viewChosen = false;
  createSmoothHeightResize({ container: () => resize, content: () => views, enabled: () => viewChosen });

  const diagramFailure = () => {
    const state = diagram();
    return props.kind === "mermaid" &&
      !props.streaming &&
      (state.status === "invalid" || state.status === "unavailable")
      ? state
      : undefined;
  };
  const invalidDiagramMessage = () => {
    const failure = diagramFailure();
    return failure?.status === "invalid" ? failure.message : "";
  };
  const previewable = () => !props.streaming && !diagramFailure();
  const title = () => (props.kind === "html" ? t("chat.preview.htmlTitle") : t("chat.preview.mermaidTitle"));
  const content = (fill: boolean) => (
    <Switch>
      <Match when={props.kind === "html"}>
        <HtmlPreviewFrame html={props.block.code} title={title()} fill={fill} onOpenLink={props.onOpenLink} />
      </Match>
      <Match when={remoteBlocked()}>
        <div class="message-preview-remote">
          <p class="message-preview-status">{t("chat.remoteContent.diagramNotDrawn")}</p>
          <Button variant="outline" size="sm" type="button" onClick={() => setRemoteAllowed(true)}>
            {t("chat.remoteContent.loadDiagram")}
          </Button>
        </div>
      </Match>
      <Match when={diagram().status === "drawing"}>
        <p class="message-preview-status" role="status">
          {t("chat.preview.drawing")}
        </p>
      </Match>
      <Match when={readyDiagram(diagram())}>
        {(ready) =>
          fill ? (
            <DiagramCanvas url={ready().url} title={title()} />
          ) : (
            <img
              class="message-preview-diagram"
              src={ready().url}
              alt={title()}
              width={ready().width}
              height={ready().height}
              decoding="sync"
            />
          )
        }
      </Match>
    </Switch>
  );
  const previewViews = (code: JSX.Element) => (
    <div class="message-preview-resize" ref={(element) => (resize = element)}>
      <SlidingTabs.ContentSlot class="message-preview-views" ref={(element) => (views = element)}>
        <SlidingTabs.Content value="preview" class="message-preview-view">
          <Show
            when={props.kind === "mermaid"}
            fallback={
              <div class="message-preview-body" data-preview-kind={props.kind}>
                {content(false)}
              </div>
            }
          >
            <ScrollEdges
              axis="y"
              label={title()}
              class="message-preview-diagram-scroll"
              viewClass="message-preview-body message-preview-diagram-view"
            >
              {content(false)}
            </ScrollEdges>
          </Show>
        </SlidingTabs.Content>
        <SlidingTabs.Content value="code" class="message-preview-view">
          {code}
        </SlidingTabs.Content>
      </SlidingTabs.ContentSlot>
    </div>
  );

  const failedDiagram = (code: JSX.Element) => (
    <>
      <div class="message-preview-failure" role="status">
        <Show
          when={diagramFailure()?.status === "unavailable"}
          fallback={
            <>
              <span>{t("chat.preview.diagramInvalid")}</span>
              <Show when={invalidDiagramMessage()}>
                {(message) => (
                  <pre class="message-preview-failure-detail" dir="ltr">
                    {message()}
                  </pre>
                )}
              </Show>
            </>
          }
        >
          <span>{t("chat.preview.diagramUnavailable")}</span>
          <Button type="button" variant="ghost" size="xs" onClick={() => setDiagramAttempt((attempt) => attempt + 1)}>
            {t("common.retry")}
          </Button>
        </Show>
      </div>
      {code}
    </>
  );

  return (
    <SlidingTabs.Root
      ref={card}
      class="message-preview"
      value={view()}
      onChange={(value: string) => {
        viewChosen = true;
        setView(value === "code" ? "code" : "preview");
      }}
    >
      <CodeBlock
        block={props.block}
        streaming={props.streaming}
        actions={
          <Show when={previewable()}>
            <SlidingTabs.List class="message-preview-switch" aria-label={t("chat.preview.switchLabel")}>
              <SlidingTabs.Trigger value="preview">{t("chat.preview.preview")}</SlidingTabs.Trigger>
              <SlidingTabs.Trigger value="code">{t("chat.preview.code")}</SlidingTabs.Trigger>
            </SlidingTabs.List>
          </Show>
        }
        trailingActions={
          <Show when={previewable()}>
            <Button
              ref={expandButton}
              type="button"
              variant="ghost"
              size="xs"
              class="message-code-copy message-preview-expand"
              data-cuelume-open=""
              onClick={() => setExpanded(true)}
            >
              <Maximize2 aria-hidden="true" />
              <span>{t("chat.preview.expandLabel")}</span>
            </Button>
          </Show>
        }
        body={previewable() ? previewViews : diagramFailure() ? failedDiagram : undefined}
      />
      <Show when={expanded() && previewable()}>
        <PreviewDialog
          title={title()}
          kind={props.kind}
          origin={() => card}
          onOpenLink={props.onOpenLink}
          onClosed={() => {
            setExpanded(false);
            if (expandButton?.isConnected) expandButton.focus({ preventScroll: true });
          }}
        >
          {content(true)}
        </PreviewDialog>
      </Show>
    </SlidingTabs.Root>
  );
}

function readyDiagram(state: DiagramState): Extract<MermaidDiagram, { status: "ready" }> | undefined {
  return state.status === "ready" ? state : undefined;
}

const FRAME_HEIGHT_LIMIT = 100;
const frameHeights = new Map<string, number>();

function rememberFrameHeight(html: string, height: number): void {
  frameHeights.delete(html);
  frameHeights.set(html, height);
  if (frameHeights.size <= FRAME_HEIGHT_LIMIT) return;
  const oldest = frameHeights.keys().next();
  if (!oldest.done) frameHeights.delete(oldest.value);
}

const CONTENT_FADE_IN: KeyframeAnimationOptions = { ...IMAGE_FADE_IN, delay: 90, fill: "backwards" };
const CONTENT_FADE_OUT: KeyframeAnimationOptions = { duration: 120, easing: "linear", fill: "forwards" };

function PreviewDialog(props: {
  title: string;
  kind: ChatPreviewKind;
  origin: () => HTMLElement | undefined;
  onOpenLink: (url: string) => void;
  onClosed: () => void;
  children: JSX.Element;
}) {
  const { t } = useText();
  let backdrop: HTMLElement | undefined;
  let surface: HTMLElement | undefined;
  let body: HTMLDivElement | undefined;
  let frame: number | undefined;
  let closing = false;

  const originTransform = (): string | undefined => {
    const origin = props.origin();
    if (!surface || !origin?.isConnected || prefersReducedMotion()) return undefined;
    const from = origin.getBoundingClientRect();
    const to = surface.getBoundingClientRect();
    if (!from.width || !from.height || !to.width || !to.height) return undefined;
    const x = from.left - to.left;
    const y = from.top - to.top;
    return `translate(${x}px, ${y}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  };

  const open = () => {
    frame = undefined;
    if (!surface?.isConnected || !backdrop) {
      frame = requestAnimationFrame(open);
      return;
    }
    const from = originTransform();
    surface.dataset.shown = "";
    backdrop.animate([{ opacity: 0 }, { opacity: 1 }], BACKDROP_IN);
    if (from) {
      surface.animate([{ transform: from }, { transform: "none" }], ZOOM_IN);
      body?.animate([{ opacity: 0 }, { opacity: 1 }], CONTENT_FADE_IN);
    } else {
      surface.animate([{ opacity: 0 }, { opacity: 1 }], IMAGE_FADE_IN);
    }
  };

  const close = () => {
    if (closing) return;
    closing = true;
    if (!surface || !backdrop) {
      props.onClosed();
      return;
    }
    const to = originTransform();
    const animations = [backdrop.animate([{ opacity: 1 }, { opacity: 0 }], BACKDROP_OUT)];
    if (to) {
      animations.push(
        surface.animate([{ transform: "none" }, { transform: to }], ZOOM_OUT),
        surface.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], {
          duration: ZOOM_OUT_DURATION,
          fill: "forwards",
        }),
      );
      if (body) animations.push(body.animate([{ opacity: 1 }, { opacity: 0 }], CONTENT_FADE_OUT));
    } else {
      animations.push(surface.animate([{ opacity: 1 }, { opacity: 0 }], CONTENT_FADE_OUT));
    }
    void Promise.all(animations.map((animation) => animation.finished))
      .catch(() => undefined)
      .then(props.onClosed);
  };

  onSettled(() => {
    open();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  });

  return (
    <Dialog.Root open onOpenChange={(isOpen) => !isOpen && close()}>
      <Dialog.Portal>
        <Dialog.Overlay ref={backdrop} class="message-preview-backdrop">
          <Dialog.Content ref={surface} class="message-preview-dialog" as="section">
            <header class="message-preview-dialog-header">
              <Dialog.Title class="message-preview-dialog-title">{props.title}</Dialog.Title>
              <Show when={props.kind === "html"}>
                <PreviewLinks surface={() => surface} onOpenLink={props.onOpenLink} />
              </Show>
              <Button
                variant="ghost"
                size="icon-sm"
                type="button"
                aria-label={t("common.close")}
                title={t("common.close")}
                data-cuelume-tap="close"
                onClick={close}
              >
                <CloseIcon />
              </Button>
            </header>
            <div ref={(element) => (body = element)} class="message-preview-dialog-body" data-preview-kind={props.kind}>
              {props.children}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function previewTarget(page: Document, href: string): string | null {
  if (!href.startsWith("#")) return safeBrowserUrl(href);
  const id = decodedUrlComponent(href.slice(1));
  return page.getElementById(id) ? `#${id}` : null;
}

function openPreviewTarget(page: Document, target: string, onOpenLink: (url: string) => void): void {
  if (target.startsWith("#")) page.getElementById(target.slice(1))?.scrollIntoView();
  else onOpenLink(target);
}

function PreviewLinks(props: { surface: () => HTMLElement | undefined; onOpenLink: (url: string) => void }) {
  const { t } = useText();
  const [targets, setTargets] = createSignal<string[]>([]);
  const documentForPreview = () => props.surface()?.querySelector("iframe")?.contentDocument;
  onSettled(() => {
    const container = props.surface();
    if (!container) return;
    const refresh = () => {
      const page = documentForPreview();
      const next = new Set<string>();
      if (page) {
        for (const link of page.querySelectorAll("a[href], area[href]")) {
          if (link.closest("[hidden]") || (link.localName === "a" && link.getClientRects().length === 0)) continue;
          const target = previewTarget(page, link.getAttribute("href") ?? "");
          if (target) next.add(target);
        }
      }
      setTargets([...next]);
    };
    refresh();
    container.addEventListener("load", refresh, true);
    return () => container.removeEventListener("load", refresh, true);
  });
  const open = (target: string) => {
    const page = documentForPreview();
    if (page) openPreviewTarget(page, target, props.onOpenLink);
  };
  return (
    <Show when={targets().length > 0}>
      <DropdownMenu.Root placement="bottom-end" gutter={4}>
        <DropdownMenu.Trigger class={buttonVariants({ variant: "ghost", size: "sm" })}>
          <Link2 aria-hidden="true" />
          {t("chat.preview.links")}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal mount={props.surface() ?? document.body}>
          <DropdownMenu.Content class="message-preview-links">
            <For each={targets()}>
              {(target) => (
                <DropdownMenu.Item onSelect={() => open(target)} title={target}>
                  <span dir="ltr">{target}</span>
                </DropdownMenu.Item>
              )}
            </For>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </Show>
  );
}

function HtmlPreviewFrame(props: { html: string; title: string; fill: boolean; onOpenLink: (url: string) => void }) {
  const [height, setHeight] = createSignal(untrack(() => frameHeights.get(props.html)));
  let frame: HTMLIFrameElement | undefined;
  let loaded: (() => void) | undefined;
  untrack(() => {
    if (!props.fill && height() === undefined) notePreviewLoading(new Promise<void>((resolve) => (loaded = resolve)));
  });
  let measuredWidth: number | undefined;
  const readHeight = () => {
    const root = frame?.contentDocument?.documentElement;
    if (!root) return undefined;
    measuredWidth = frame?.clientWidth;
    const next = Math.ceil(root.getBoundingClientRect().height);
    return () => {
      if (!props.fill && next > 0) rememberFrameHeight(props.html, next);
      setHeight(next);
    };
  };
  const readShownHeight = () => {
    if (!frame?.checkVisibility({ contentVisibilityAuto: true })) return undefined;
    if (frame.clientWidth === 0 || frame.clientWidth === measuredWidth) return undefined;
    const { top, bottom } = frame.getBoundingClientRect();
    return bottom > 0 && top < window.innerHeight ? readHeight() : undefined;
  };
  const measure = () => readHeight()?.();
  const openLink = (event: MouseEvent) => {
    const page = frame?.contentDocument;
    if (!page) return;
    const path = event.composedPath();
    const link = [...page.querySelectorAll("a, area")].find((anchor) => path.includes(anchor));
    if (!link) return;
    event.preventDefault();
    const target = previewTarget(page, link.getAttribute("href") ?? "");
    if (target) openPreviewTarget(page, target, props.onOpenLink);
  };
  onSettled(() => {
    if (!frame) return;
    let width: number | undefined;
    let pending: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || entry.contentRect.width === width) return;
      width = entry.contentRect.width;
      if (pending !== undefined) return;
      pending = requestAnimationFrame(() => {
        pending = undefined;
        measure();
      });
    });
    observer.observe(frame);
    const forget = props.fill ? undefined : measurePreviewsWith(readShownHeight);
    return () => {
      forget?.();
      observer.disconnect();
      if (pending !== undefined) cancelAnimationFrame(pending);
    };
  });
  return (
    <iframe
      ref={(element) => (frame = element)}
      class="message-preview-frame"
      title={props.title}
      sandbox="allow-same-origin"
      referrerpolicy="no-referrer"
      srcdoc={chatHtmlPreviewDocument(props.html)}
      style={props.fill || height() === undefined ? undefined : `--message-preview-height: ${height()}px`}
      onLoad={() => {
        measure();
        loaded?.();
        frame?.contentDocument?.addEventListener("click", openLink);
      }}
    />
  );
}
