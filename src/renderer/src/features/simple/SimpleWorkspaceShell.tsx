import type { OwnerProfile } from "@marion/contracts/ipc";
import { Button, ChevronLeft, InlineDialog } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  type ParentProps,
  Show,
  untrack,
} from "solid-js";
import { useLayout } from "../../layout";
import { CONVERSATION_MIN_WIDTH } from "../../layout-constants";
import { usePlatform } from "../../platform";
import { bindViewSwapHost } from "../../view-swap";
import { useOptionalMarionCode } from "../marion-code/marion-code-context";
import { useWindowPage, type WindowPage, windowPageKind } from "../window/window-page-context";
import { SimpleSidebar } from "./SimpleSidebar";
import { createExitGhost } from "./simple-motion";

export type SimpleWorkspaceShellProps = ParentProps<{
  account: () => OwnerProfile;
  windowPage: WindowPage;
  page?: JSX.Element;
  settingsOpen: boolean;
  settings: JSX.Element;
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
  let mainElement: HTMLDivElement | undefined;
  let settingsElement: HTMLDivElement | undefined;
  const settingsTitleId = createUniqueId();
  const [mobileChatOpen, setMobileChatOpen] = createSignal(untrack(windowPage.chatOpenRequest) > 0);
  const mobileMedia = typeof window !== "undefined" ? window.matchMedia("(max-width: 700px)") : null;
  const [mobileLayout, setMobileLayout] = createSignal(mobileMedia?.matches ?? false);
  if (mobileMedia) {
    const onChange = (event: MediaQueryListEvent) => setMobileLayout(event.matches);
    mobileMedia.addEventListener("change", onChange);
    onCleanup(() => mobileMedia.removeEventListener("change", onChange));
  }

  const settingsOpen = () => props.settingsOpen;
  const chatIsPushed = () => mobileLayout() && mainElement?.parentElement?.getAnimations().length !== 0;
  onCleanup(
    bindViewSwapHost((area) =>
      (area === "page" && settingsElement?.isConnected) || chatIsPushed() ? undefined : mainElement,
    ),
  );
  const fullPageOpen = () => windowPageKind(props.windowPage) !== "agents";
  const pageOpen = () => fullPageOpen() || settingsOpen();
  const marionCode = useOptionalMarionCode();
  createEffect(pageOpen, (open) => {
    if (open) marionCode?.closeMarionCode();
  });
  createEffect(
    windowPage.chatOpenRequest,
    () => {
      setMobileChatOpen(true);
    },
    { defer: true },
  );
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
  const foldedForPanel = () => collapsed() && !layout.leftPanelCollapsed() && !simpleSidebarCrowdsChat(windowWidth());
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

  createExitGhost({ open: settingsOpen, element: () => settingsElement });

  return (
    <div
      ref={platform.setAppFrameElement}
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
          "is-folded-for-panel": foldedForPanel(),
        },
      ]}
    >
      <SimpleSidebar
        inert={settingsOpen()}
        account={props.account}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
        onOpenChat={() => setMobileChatOpen(true)}
        onOpenPage={() => setMobileChatOpen(true)}
      />

      <div class="simple-main" inert={settingsOpen()}>
        <div class="simple-mobile-topbar">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="simple-mobile-back"
            aria-label={t("app.simple.backToChats")}
            onClick={() => {
              if (pageOpen() || props.windowPage !== "agents") windowPage.showAgents();
              setMobileChatOpen(false);
            }}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
        </div>

        <div ref={(element) => (mainElement = element)} class="simple-main-content">
          <div
            class="simple-main-panes server-connection-workspace"
            data-covered={fullPageOpen() ? "" : undefined}
            inert={pageOpen()}
            aria-hidden={pageOpen() ? "true" : undefined}
          >
            {props.connection}
            <div class="server-connection-content" hidden={props.initialLoading}>
              {props.children}
            </div>
          </div>

          <div class="simple-window-strip" aria-hidden="true" />
          <Show when={fullPageOpen()}>
            <div class="conversation-panel window-page simple-page-view">{props.page}</div>
          </Show>
        </div>
      </div>

      <Show when={settingsOpen()}>
        <div
          ref={(element) => (settingsElement = element)}
          class="simple-settings-backdrop"
          data-settings-menu-layer=""
        >
          <Button
            type="button"
            variant="ghost"
            class="simple-settings-scrim"
            aria-label={t("common.close")}
            tabindex={-1}
            onClick={() => windowPage.showAgents()}
          />
          <InlineDialog class="simple-settings-modal" labelledBy={settingsTitleId}>
            <div class="simple-settings-modal-header">
              <div class="simple-settings-modal-spacer" aria-hidden="true" />
              <span id={settingsTitleId} class="simple-settings-modal-title">
                {t("app.rail.settings")}
              </span>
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
            <div class="simple-settings-modal-body">{props.settings}</div>
          </InlineDialog>
        </div>
      </Show>

      {props.after}
    </div>
  );
}
