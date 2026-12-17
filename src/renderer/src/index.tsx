import { PHONE_REFRESH_DATA_EVENT } from "@marion/contracts/ipc";
import { installPointerFocusGuard } from "@marion/ui/pointer-focus";
import { render } from "@solidjs/web";
import "katex/contrib/copy-tex";
import "./selection-copy";
import { App } from "./App";
import { startActionSounds } from "./action-sounds";
import { syncAppearance } from "./appearance-choice";
import "./dev-worktree";
import { createRemoteChatContent, RemoteChatContentProvider } from "./features/servers/remote-chat-content";
import { WindowBackdropBubbles } from "./features/window/backdrop-bubbles";
import { readChatWindowTarget } from "./features/window/chat-window";
import { syncLogoColor } from "./logo-color";
import { installPageBusy } from "./page-busy";
import { startRendererTiming } from "./renderer-timing";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Renderer root element was not found.");
}

performance.mark("marion:renderer-start");
if (__MARION_PERF_PROBES__) {
  const { installRendererPerfProbes } = await import("./perf-probes");
  installRendererPerfProbes();
}
installPointerFocusGuard();
installPageBusy();
syncAppearance({ windowGlass: true });
syncLogoColor();
startActionSounds();
startRendererTiming();

const mountApp = () =>
  render(
    () => (
      <RemoteChatContentProvider value={createRemoteChatContent(window.marion.hostAdmin)}>
        <WindowBackdropBubbles>
          <App chatWindow={readChatWindowTarget(window.location.search)} />
        </WindowBackdropBubbles>
      </RemoteChatContentProvider>
    ),
    root,
  );

let disposeApp = mountApp();
if (document.documentElement.dataset.marionPhone !== undefined) {
  window.addEventListener(PHONE_REFRESH_DATA_EVENT, () => {
    disposeApp();
    disposeApp = mountApp();
  });
}
