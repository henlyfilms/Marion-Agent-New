import type { JSX } from "@solidjs/web";
import { omit, onCleanup, type ParentProps, Show } from "solid-js";
import { type WindowPage, windowPageKind } from "./features/window/window-page-context";
import { useLayout } from "./layout";
import { LEFT_PANEL_COMPACT } from "./layout-constants";
import { usePlatform } from "./platform";
import { bindViewSwapHost } from "./view-swap";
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

  let frame: HTMLDivElement | undefined;
  let panes: HTMLDivElement | undefined;
  onCleanup(bindViewSwapHost((area) => (area === "page" ? frame : panes)));

  const compactWidth = () => props.compact && (!pageOpen() || layout.leftPanelNarrow());
  const leftPanelWidth = () => (compactWidth() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth());
  const leftPanelOpenWidth = () => (layout.leftPanelAutoCompact() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth());

  return (
    <div
      {...rest}
      ref={(element: HTMLDivElement) => {
        frame = element;
        platform.setAppFrameElement(element);
      }}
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
        ref={(element) => (panes = element)}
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
        <div class="conversation-panel window-page">{props.page}</div>
      </Show>
      {props.after}
    </div>
  );
}
