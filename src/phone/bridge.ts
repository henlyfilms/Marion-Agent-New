import { installCardDrafts } from "./card-drafts";
import { installPhoneShell } from "./phone-shell";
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
installCardDrafts();
