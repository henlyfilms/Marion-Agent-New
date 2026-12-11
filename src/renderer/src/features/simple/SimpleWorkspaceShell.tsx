import type { OwnerProfile } from "@marion/contracts/ipc";
import { Button, ChevronLeft } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, type ParentProps, Show } from "solid-js";
import { useLayout } from "../../layout";
import { CONVERSATION_MIN_WIDTH } from "../../layout-constants";
import { usePlatform } from "../../platform";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useOptionalMarionCode } from "../marion-code/marion-code-context";
import { useWindowPage, type WindowPage, windowPageKind } from "../window/window-page-context";
import { SimpleSidebar } from "./SimpleSidebar";
import { createExitGhost, createSimpleAgentSwap } from "./simple-motion";

export type SimpleWorkspaceShellProps = ParentProps<{
  account: () => OwnerProfile;
  windowPage: WindowPage;
  page?: JSX.Element;
  connection?: JSX.Element;
  initialLoading?: boolean;
  after?: JSX.Element;
  hiddenBehindMarionCode?: boolean;
}>;

const SIMPLE_SIDEBAR_MIN_WIDTH = 280;
const SIMPLE_SIDEBAR_MAX_WIDTH = 340;
const SIMPLE_SIDEBAR_VIEWPORT_SHARE = 0.26;

function simpleSidebarCrowdsChat(windowWidth: number): boolean {
  const sidebarWidth = Math.min(
    SIMPLE_SIDEBAR_MAX_WIDTH,
    Math.max(SIMPLE_SIDEBAR_MIN_WIDTH, windowWidth * SIMPLE_SIDEBAR_VIEWPORT_SHARE),
  );
  return windowWidth - sidebarWidth < CONVERSATION_MIN_WIDTH;
}

export function SimpleWorkspaceShell(props: SimpleWorkspaceShellProps) {
  const { t } = useText();
  const layout = useLayout();
  const platform = usePlatform();
  const windowPage = useWindowPage();
  const { activeAgent } = useAgents();
  const channels = useChannels();
  let shellElement: HTMLDivElement | undefined;
  let pageViewElement: HTMLDivElement | undefined;
  let settingsElement: HTMLDivElement | undefined;
  const [mobileChatOpen, setMobileChatOpen] = createSignal(false);
  const mobileMedia = typeof window !== "undefined" ? window.matchMedia("(max-width: 700px)") : null;
  const [mobileLayout, setMobileLayout] = createSignal(mobileMedia?.matches ?? false);
  if (mobileMedia) {
    const onChange = (event: MediaQueryListEvent) => setMobileLayout(event.matches);
    mobileMedia.addEventListener("change", onChange);
    onCleanup(() => mobileMedia.removeEventListener("change", onChange));
  }

  const pageOpen = () => windowPageKind(props.windowPage) !== "agents";
  const marionCode = useOptionalMarionCode();
  createEffect(
    () => windowPageKind(props.windowPage),
    (kind) => {
      if (kind !== "agents") marionCode?.closeMarionCode();
    },
  );
  const settingsOpen = () => windowPageKind(props.windowPage) === "settings";
  const fullPageOpen = () => pageOpen() && !settingsOpen();
  const mobileDetailShown = () => mobileChatOpen() || pageOpen();
  const [windowWidth, setWindowWidth] = createSignal(typeof window !== "undefined" ? window.innerWidth : 0);
  const autoCompact = createMemo(
    () => windowWidth() > 0 && simpleSidebarCrowdsChat(windowWidth() - layout.dockedSidePanelWidth()),
  );
  const [expandedOverCompact, setExpandedOverCompact] = createSignal(false);
  if (typeof window !== "undefined") {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    onCleanup(() => window.removeEventListener("resize", onResize));
  }
  createEffect(autoCompact, (compact) => {
    if (!compact) setExpandedOverCompact(false);
  });
  const collapsed = () => !mobileLayout() && (layout.leftPanelCollapsed() || (autoCompact() && !expandedOverCompact()));
  const isDarwin = () => platform.appInfo()?.platform === "darwin";

  const toggleCollapse = () => {
    if (mobileLayout()) return;
    if (collapsed()) {
      layout.setSidebarCollapsed(false);
      setExpandedOverCompact(autoCompact());
      return;
    }
    if (autoCompact()) setExpandedOverCompact(false);
    else layout.setSidebarCollapsed(true);
  };

  onCleanup(layout.bindSimpleSidebarToggle(toggleCollapse));

  createExitGhost({ open: fullPageOpen, element: () => pageViewElement });
  createExitGhost({ open: settingsOpen, element: () => settingsElement });
  createSimpleAgentSwap({
    root: () => shellElement,
    agentId: () => (channels.state.selectedId ? "" : (activeAgent()?.id ?? "")),
    view: () => props.windowPage,
    enabled: () => !pageOpen() && !mobileLayout(),
  });

  return (
    <div
      ref={(element) => {
        shellElement = element;
        platform.setAppFrameElement(element);
      }}
      data-ui-mode="simple"
      inert={props.hiddenBehindMarionCode}
      aria-hidden={props.hiddenBehindMarionCode ? "true" : undefined}
      data-window-page={props.windowPage}
      data-window-page-kind={windowPageKind(props.windowPage)}
      class={[
        "simple-shell",
        {
          "simple-shell-platform-darwin": isDarwin(),
          "simple-shell-mobile-chat": mobileDetailShown(),
        },
      ]}
    >
      <SimpleSidebar
        account={props.account}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        onOpenChat={() => setMobileChatOpen(true)}
        onOpenPage={() => setMobileChatOpen(true)}
      />

      <div class="simple-main">
        <div class="simple-mobile-topbar">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="simple-mobile-back"
            aria-label={t("app.simple.backToChats")}
            onClick={() => {
              if (props.windowPage !== "agents") windowPage.showAgents();
              setMobileChatOpen(false);
            }}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
        </div>

        <div class="simple-main-content">
          <div
            class="simple-main-panes server-connection-workspace"
            hidden={fullPageOpen()}
            inert={pageOpen()}
            aria-hidden={pageOpen() ? "true" : undefined}
          >
            {props.connection}
            <div class="server-connection-content" hidden={props.initialLoading}>
              {props.children}
            </div>
          </div>

          <Show when={fullPageOpen()}>
            <div ref={(element) => (pageViewElement = element)} class="conversation-panel window-page simple-page-view">
              {props.page}
            </div>
          </Show>
        </div>
      </div>

      <Show when={settingsOpen()}>
        <div ref={(element) => (settingsElement = element)} class="simple-settings-backdrop">
          <Button
            type="button"
            variant="ghost"
            class="simple-settings-scrim"
            aria-label={t("common.close")}
            tabindex={-1}
            onClick={() => windowPage.showAgents()}
          />
          <section class="simple-settings-modal" aria-label={t("app.rail.settings")}>
            <div class="simple-settings-modal-header">
              <div class="simple-settings-modal-spacer" aria-hidden="true" />
              <span class="simple-settings-modal-title">{t("app.rail.settings")}</span>
              <div class="simple-settings-modal-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  class="simple-settings-done-btn"
                  onClick={() => windowPage.showAgents()}
                >
                  {t("common.done")}
                </Button>
              </div>
            </div>
            <div class="simple-settings-modal-body">{props.page}</div>
          </section>
        </div>
      </Show>

      {props.after}
    </div>
  );
}
