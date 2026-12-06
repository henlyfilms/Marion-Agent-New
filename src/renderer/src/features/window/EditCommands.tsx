import { toast } from "@marion/ui";
import { onSettled } from "solid-js";
import { appPort } from "../../app-port";
import {
  type EditRouterDependencies,
  editShortcutCommand,
  registeredEditSurfaces,
  routeEditCommand,
} from "../../edit-commands";
import { usePlatform } from "../../platform";

const EDIT_NOTICE_ID = "edit-history-notice";

function isEditable(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement) return !element.readOnly && !element.disabled;
  if (element instanceof HTMLInputElement) return !element.readOnly && !element.disabled;
  return element instanceof HTMLElement && element.isContentEditable;
}

const dependencies: EditRouterDependencies = {
  surfaces: registeredEditSurfaces,
  activeElement: () => document.activeElement,
  isEditable,
  nativeEdit: (command) => {
    document.execCommand(command);
  },
  notify: (message) => {
    toast(message, { id: EDIT_NOTICE_ID });
  },
};

export function EditCommands() {
  const platform = usePlatform();
  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = editShortcutCommand(event, platform.appInfo()?.platform === "darwin" ? "mac" : "other");
      if (command && routeEditCommand(command, "shortcut", dependencies) === "app") event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    const stop = appPort().onEditCommand(({ command }) => {
      routeEditCommand(command, "menu", dependencies);
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      stop();
    };
  });
  return undefined;
}
