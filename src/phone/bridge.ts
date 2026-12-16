import { installAppRefresh, servedBuild } from "./app-refresh";
import { installCardDrafts } from "./card-drafts";
import { installPhoneShell } from "./phone-shell";
import { phoneTransport } from "./transport";
import { installPhoneUrlRewrite } from "./url-rewrite";
import "../preload/index";

installPhoneUrlRewrite();

if (typeof window.requestIdleCallback !== "function") {
  window.requestIdleCallback = (callback) => {
    const start = Date.now();
    return window.setTimeout(
      () => callback({ didTimeout: false, timeRemaining: () => Math.max(0, 50 - (Date.now() - start)) }),
      1,
    );
  };
  window.cancelIdleCallback = (handle) => window.clearTimeout(handle);
}

document.documentElement.dataset.marionPhone = "";
installPhoneShell();
const drafts = installCardDrafts();
installAppRefresh({
  onResync: (listener) => phoneTransport.onResync(listener),
  busy: () => phoneTransport.busy,
  saveDrafts: drafts.saveNow,
  reload: () => location.reload(),
  report: (text, error) => phoneTransport.report(text, error),
  fetchBuild: servedBuild,
  now: () => Date.now(),
});
