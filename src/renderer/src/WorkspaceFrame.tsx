import { replayEnterMotion } from "@marion/ui/utils";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, omit, type ParentProps, Show } from "solid-js";
import { createExitGhost } from "./features/simple/simple-motion";
import { freezePageExitLayout } from "./features/window/page-exit-layout";
import { type WindowPage, windowPageKind } from "./features/window/window-page-context";
import { useLayout } from "./layout";
import { LEFT_PANEL_COMPACT } from "./layout-constants";
import { usePlatform } from "./platform";
import { WorkspaceLeftPanelResizer } from "./WorkspaceLeftPanelResizer";

type WorkspaceFrameProps = ParentProps<
  {
    compact: boolean;
    hidden?: boolean;
    left: JSX.Element;
    windowPage: WindowPage;
    page?: JSX.Element;
    connection?: JSX.Element;
    initialLoading?: boolean;
    after?: JSX.Element;
  } & Omit<JSX.HTMLAttributes<HTMLDivElement>, "children">
>;

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const platform = usePlatform();
  const layout = useLayout();
  const pageOpen = () => windowPageKind(props.windowPage) !== "agents";
  const rest = omit(
    props,
    "compact",
    "hidden",
    "left",
    "windowPage",
    "page",
    "after",
    "children",
    "connection",
    "initialLoading",
    "class",
  );

  const [panes, setPanes] = createSignal<HTMLDivElement>();
  const [pageElement, setPageElement] = createSignal<HTMLDivElement>();
  createEffect(
    () => [props.windowPage, pageOpen()] as const,
    ([, open]) => {
      const entering = open ? pageElement() : panes();
      if (entering) replayEnterMotion(entering, open ? "rise" : "fade");
    },
    { defer: true },
  );

  createExitGhost({
    open: pageOpen,
    element: pageElement,
    prepare: freezePageExitLayout,
  });

  const compactWidth = () => props.compact && (!pageOpen() || layout.leftPanelNarrow());
  const leftPanelWidth = () => (compactWidth() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth());
  const leftPanelOpenWidth = () => (layout.leftPanelAutoCompact() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth());

  return (
    <div
      {...rest}
      ref={platform.setAppFrameElement}
      data-window-page={props.windowPage}
      data-window-page-kind={windowPageKind(props.windowPage)}
      data-ui-mode={layout.uiMode()}
      class={[
        "app-frame",
        props.class,
        {
          "app-frame-sidebar-compact": props.compact,
          "app-frame-sidebar-closed": layout.sidebarClosed(),
          "app-frame-edge": platform.appInfo() !== null,
          "app-frame-with-server-rail": layout.serverRailVisible(),
          "app-frame-page-open": pageOpen(),
          "app-frame-platform-darwin": platform.appInfo()?.platform === "darwin",
        },
      ]}
      aria-hidden={props.hidden ? "true" : undefined}
      style={`--left-panel-width: ${leftPanelWidth()}px; --left-panel-open-width: ${leftPanelOpenWidth()}px`}
    >
      {props.left}
      <WorkspaceLeftPanelResizer />
      <div
        ref={setPanes}
        class="app-frame-panes server-connection-workspace"
        inert={pageOpen()}
        aria-hidden={pageOpen() ? "true" : undefined}
      >
        {props.connection}
        <div class="server-connection-content" hidden={props.initialLoading}>
          {props.children}
        </div>
      </div>
      <Show when={pageOpen()}>
        <div ref={setPageElement} class="conversation-panel window-page">
          {props.page}
        </div>
      </Show>
      {props.after}
    </div>
  );
}
