import { decodeBrowserPermissionAnswer } from "@openbot/contracts/team-protocol/browser-permissions-v1";
import type { IpcMainInvokeEvent } from "electron";
import type { BrowserHost } from "../../backend/browser-host";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { BrowserPictureInPicture } from "../browser-picture-in-picture";
import type { DetachedBrowserWindow } from "../detached-browser-window";
import {
  parseBrowserBounds,
  parseBrowserNavigate,
  parseBrowserOpen,
  parseBrowserTeachStop,
  parseBrowserWindowAction,
  parseBrowserWindowModel,
  parseHttpSignInAnswer,
  parseVisibility,
} from "./browser-inputs";
import { authorizedHandler, eventHandler, handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { optionalPayload, stringPayload } from "./validation";

export interface BrowserIpcDependencies {
  browserPictureInPicture: Pick<BrowserPictureInPicture, "open" | "close" | "dock" | "hide">;
  detachedBrowserWindow: Pick<
    DetachedBrowserWindow,
    | "open"
    | "close"
    | "focus"
    | "dock"
    | "publishModel"
    | "model"
    | "sendAction"
    | "requireMainRenderer"
    | "requireWindowRenderer"
  >;
  browser: Pick<
    BrowserHost,
    | "open"
    | "activate"
    | "loadUrl"
    | "navigate"
    | "reload"
    | "stop"
    | "answerPermission"
    | "close"
    | "takeUserControl"
    | "releaseUserControl"
    | "startTeach"
    | "stopTeach"
    | "listTabs"
    | "getDisplayState"
    | "getControlState"
    | "capturePreview"
    | "setVisible"
    | "answerHttpSignIn"
  >;
}

export function browserIpcHandlers({
  browserPictureInPicture,
  detachedBrowserWindow,
  browser,
}: BrowserIpcDependencies): Pick<IpcGroupHandlers, "browser"> {
  const fromMainRenderer = (event: IpcMainInvokeEvent) => detachedBrowserWindow.requireMainRenderer(event.sender.id);
  const fromBrowserWindow = (event: IpcMainInvokeEvent) => detachedBrowserWindow.requireWindowRenderer(event.sender.id);
  return {
    browser: {
      open: payloadHandler(parseBrowserOpen, (parsed) =>
        runCauseEffect(
          browser.open(parsed.url, parsed.ownerThreadId ?? null, parsed.ownerAgentId ?? null, parsed.focus),
        ),
      ),
      activate: payloadHandler(stringPayload("tabId"), (tabId) => runCauseEffect(browser.activate(tabId))),
      navigate: payloadHandler(parseBrowserNavigate, (parsed) =>
        "url" in parsed
          ? runCauseEffect(browser.loadUrl(parsed.tabId, parsed.url))
          : runCauseEffect(browser.navigate(parsed.tabId, parsed.direction)),
      ),
      reload: payloadHandler(stringPayload("tabId"), (tabId) => runCauseEffect(browser.reload(tabId))),
      close: payloadHandler(stringPayload("tabId"), (tabId) => runCauseEffect(browser.close(tabId))),
      stop: payloadHandler(stringPayload("tabId"), (tabId) => runCauseEffect(browser.stop(tabId))),
      answerPermission: payloadHandler(decodeBrowserPermissionAnswer, (answer) =>
        runCauseEffect(browser.answerPermission(answer)),
      ),
      answerHttpSignIn: payloadHandler(parseHttpSignInAnswer, (answer) =>
        runCauseEffect(browser.answerHttpSignIn(answer)),
      ),
      takeControl: payloadHandler(stringPayload("tabId"), (tabId) =>
        runCauseEffect(browser.takeUserControl(tabId, { kind: "local" })),
      ),
      releaseControl: payloadHandler(stringPayload("tabId"), (tabId) => browser.releaseUserControl(tabId)),
      startTeach: payloadHandler(stringPayload("tabId"), (tabId) =>
        runCauseEffect(browser.startTeach(tabId, { kind: "local" })),
      ),
      stopTeach: payloadHandler(parseBrowserTeachStop, (input) =>
        browser.stopTeach(input.tabId, { kind: "local" }, input.save),
      ),
      listTabs: handler(() => browser.listTabs()),
      getDisplayState: handler(() => browser.getDisplayState()),
      getControlState: handler(() => browser.getControlState()),
      capturePreview: payloadHandler(stringPayload("tabId"), (tabId) => runCauseEffect(browser.capturePreview(tabId))),
      setVisible: payloadHandler(parseVisibility, (parsed) => runCauseEffect(browser.setVisible(parsed))),
      openPictureInPicture: payloadHandler(optionalPayload(parseBrowserBounds), (bounds) => {
        detachedBrowserWindow.close();
        return runCauseEffect(browserPictureInPicture.open(bounds));
      }),
      closePictureInPicture: handler(() => browserPictureInPicture.close()),
      dockPictureInPicture: handler(() => browserPictureInPicture.dock()),
      hidePictureInPicture: handler(() => browserPictureInPicture.hide()),
      openWindow: payloadHandler(optionalPayload(parseBrowserBounds), (bounds) => {
        browserPictureInPicture.close();
        return runCauseEffect(detachedBrowserWindow.open(bounds));
      }),
      closeWindow: handler(() => detachedBrowserWindow.close()),
      focusWindow: handler(() => detachedBrowserWindow.focus()),
      dockWindow: eventHandler((event) => detachedBrowserWindow.dock(event.sender.id)),
      publishWindowModel: authorizedHandler(fromMainRenderer, parseBrowserWindowModel, (_event, model) =>
        detachedBrowserWindow.publishModel(model),
      ),
      getWindowModel: eventHandler((event) => detachedBrowserWindow.model(event.sender.id)),
      sendWindowAction: authorizedHandler(fromBrowserWindow, parseBrowserWindowAction, (_event, action) =>
        detachedBrowserWindow.sendAction(action),
      ),
    },
  };
}
