import BrowserFullView from "@marion/ui/features/browser/BrowserFullView";
import type { BrowserTeachBar } from "@marion/ui/features/browser/BrowserTeachBar";
import type { BrowserPageMenu } from "@marion/ui/features/browser/browser-page-cover";
import { type ComponentProps, createMemo, onCleanup, Show } from "solid-js";
import { browserSessionHistory, canReopenBrowserTab } from "../browser/browser-tab-session";
import { createComputerTeach } from "../task-teach/computer-teach";
import { TaskTeachRun } from "../task-teach/TaskTeachRun";
import { BrowserDockAdapter } from "./BrowserDockAdapter";
import { createBrowserFullViewControls } from "./browser-full-view-controls";
import { useConversationViewScope } from "./conversation-scope";

type BrowserTeachBarProps = ComponentProps<typeof BrowserTeachBar>;

export interface BrowserPaneMode {
  open: boolean;
  coveringMenus: readonly (BrowserPageMenu | undefined)[];
}

export default function BrowserFullViewAdapter(adapter: { pane?: BrowserPaneMode | undefined }) {
  const {
    props,
    activeBrowserTab,
    browserControlForTab,
    browserControllerForTab,
    browserExpandedOpen,
    browserTabOwner,
    navigateBrowserTab,
    openBrowserAddress,
    browserCanDetach,
    openBrowserWindow,
    reloadBrowserTab,
    stopBrowserTab,
    answerBrowserHttpSignIn,
    setActiveRightPanel,
    setBrowserSurfaceElement,
    setBrowserPaneSurfaceElement,
    releaseBrowserPaneSurface,
    showBrowserPip,
    browserTeach,
    browserTeachRecording,
    changeBrowserTeach,
    closeBrowserTeach,
    startBrowserTeach,
    stopBrowserTeach,
  } = useConversationViewScope();
  const controls = createBrowserFullViewControls();
  const windowOpener = () => (browserCanDetach() ? openBrowserWindow : undefined);

  const mac = createComputerTeach("mac", () => props.agent?.id ?? "");
  const macTeach = (name: string): BrowserTeachBarProps | undefined => {
    const recording = mac.recording();
    if (!recording) return undefined;
    return {
      agentName: name,
      pending: mac.pending(),
      startedAt: recording.startedAt,
      steps: recording.steps.length,
      gaps: recording.steps.filter((step) => step.kind === "gap").length,
      paused: recording.phase === "paused",
      pausedMs: recording.pausedMs,
      limit: recording.limit,
      onPause: () => mac.change("pause"),
      onResume: () => mac.change("resume"),
      onUndo: () => mac.change("undo"),
      onStart: () => undefined,
      onSave: () => void mac.save(),
      onClose: () => void mac.discard(),
    };
  };

  const teach = createMemo((): BrowserTeachBarProps | undefined => {
    const name = props.agent?.name;
    if (name === undefined) return undefined;
    const recordingMac = macTeach(name);
    if (recordingMac) return recordingMac;
    const current = browserTeach();
    if (!current) return undefined;
    const recording = browserTeachRecording();
    return {
      agentName: name,
      pending: current.pending,
      startedAt: current.phase === "recording" ? (recording?.startedAt ?? current.startedAt) : null,
      steps: recording?.steps.length,
      gaps: recording?.steps.filter((step) => step.kind === "gap").length,
      paused: recording?.phase === "paused",
      pausedMs: recording?.pausedMs,
      limit: recording?.limit,
      macUnavailable: !mac.available(),
      onStartMac:
        mac.available() && current.phase !== "recording"
          ? () => {
              closeBrowserTeach();
              void mac.start();
            }
          : undefined,
      onPause: () => changeBrowserTeach("pause"),
      onResume: () => changeBrowserTeach("resume"),
      onUndo: () => changeBrowserTeach("undo"),
      onStart: () => void startBrowserTeach(),
      onSave: () => void stopBrowserTeach(true),
      onClose: () => (current.phase === "recording" ? void stopBrowserTeach(false) : closeBrowserTeach()),
    };
  });

  let paneSurface: HTMLDivElement | undefined;
  const setPaneSurface = (element: HTMLDivElement | undefined) => {
    paneSurface = element;
    setBrowserPaneSurfaceElement(element);
  };
  if (adapter.pane) onCleanup(() => releaseBrowserPaneSurface(paneSurface));
  const full = () => adapter.pane === undefined;

  return (
    <BrowserFullView
      open={adapter.pane ? adapter.pane.open : browserExpandedOpen()}
      pane={adapter.pane !== undefined}
      coveringMenus={adapter.pane?.coveringMenus}
      macWindowControls={props.platform === "darwin"}
      shortcuts={!full() ? undefined : props.platform === "darwin" ? "mac" : "pc"}
      tabs={controls.tabs()}
      activeTab={activeBrowserTab()}
      history={browserSessionHistory(controls.serverId())}
      canReopen={canReopenBrowserTab(controls.serverId())}
      controlForTab={browserControlForTab}
      controllerForTab={browserControllerForTab}
      ownerForTab={browserTabOwner}
      profileForTab={controls.profileForTab}
      onActivateTab={controls.activateTab}
      onCloseTabs={controls.closeTabs}
      onNewTab={controls.newTab}
      onDuplicateTab={controls.duplicateTab}
      onMoveTab={controls.moveTab}
      onReopenTab={controls.reopenTab}
      onReload={(tabId) => void reloadBrowserTab(tabId)}
      onStop={(tabId) => void stopBrowserTab(tabId)}
      onNavigate={(tabId, direction) => void navigateBrowserTab(tabId, direction)}
      onOpenAddress={(url, tabId) => void openBrowserAddress(url, tabId === undefined)}
      canEnterPip={browserCanDetach()}
      canOpenWindow={browserCanDetach()}
      onSurface={full() ? setBrowserSurfaceElement : setPaneSurface}
      onBack={() => setActiveRightPanel("browser")}
      onOpenFullView={full() ? undefined : () => setActiveRightPanel("browser-expanded")}
      onEnterPip={showBrowserPip}
      onOpenWindow={windowOpener()}
      onHttpSignIn={answerBrowserHttpSignIn}
      teach={full() ? teach() : undefined}
      dialogs={
        <Show when={mac.draft()}>
          {(shown) => (
            <TaskTeachRun
              draft={shown()}
              agents={props.agent ? [{ id: props.agent.id, name: props.agent.name }] : []}
              onClose={mac.closeDraft}
            />
          )}
        </Show>
      }
      dock={
        <Show when={full()}>
          <BrowserDockAdapter tab={activeBrowserTab()} overlay={props.server !== undefined} />
        </Show>
      }
    />
  );
}
