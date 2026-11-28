import type { AppTranslate } from "@openbot/i18n";
import { type BrowserWindow, dialog, type OpenDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { HostedSiteDesktopService } from "../hosted-site-service";
import { parseDeleteHostedSite, parsePublishHostedSite, parseReplaceHostedSite } from "./app-inputs";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

export interface HostedSiteIpcDependencies {
  hostedSites: HostedSiteDesktopService;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function hostedSiteIpcHandlers({
  hostedSites,
  getMainWindow,
  translate,
}: HostedSiteIpcDependencies): Pick<IpcGroupHandlers, "hostedSites"> {
  return {
    hostedSites: {
      list: scopedQueryHandler(() => runCauseEffect(hostedSites.list())),
      chooseDirectory: handler(async () => {
        const mainWindow = getMainWindow();
        const options: OpenDialogOptions = {
          title: translate("dialog.chooseSiteDirectory"),
          properties: ["openDirectory"],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, options)
          : await dialog.showOpenDialog(options);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      }),
      publish: payloadHandler(parsePublishHostedSite, (site) => runCauseEffect(hostedSites.publish(site))),
      replace: payloadHandler(parseReplaceHostedSite, (site) => runCauseEffect(hostedSites.replace(site))),
      delete: scopedHandler(parseDeleteHostedSite, ({ siteId }) => runCauseEffect(hostedSites.delete(siteId))),
    },
  };
}
