import type { AppTranslate } from "@openbot/i18n";
import { type BrowserWindow, dialog } from "electron";

export function createPersonalWebPairingQuestion(options: {
  translate: AppTranslate;
  ensureMainWindow: () => Promise<BrowserWindow>;
  presentMainWindow: (window: BrowserWindow) => void;
}): (request: { deviceName: string; code: string }) => Promise<boolean> {
  return async ({ deviceName, code }) => {
    const window = await options.ensureMainWindow();
    if (window.isDestroyed()) return false;
    options.presentMainWindow(window);
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: options.translate("extension.phone.pairQuestionTitle", { name: deviceName }),
      detail: options.translate("extension.phone.pairQuestionDetail", { name: deviceName, code }),
      buttons: [options.translate("extension.phone.pairAllow"), options.translate("extension.phone.pairDeny")],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    return response === 0;
  };
}
