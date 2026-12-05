import type { EditCommand } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import type { MenuItemConstructorOptions } from "electron";

export interface EditCommandContents {
  isDestroyed(): boolean;
  undo(): void;
  redo(): void;
}

export interface EditCommandDependencies<Contents extends EditCommandContents, Target> {
  focusedContents: () => Contents | null;
  appRendererOf: (contents: Contents) => Target | null;
  sendToAppRenderer: (target: Target, command: EditCommand) => void;
}

export type EditCommandRoute = "native" | "renderer" | "none";

export function runEditCommand<Contents extends EditCommandContents, Target>(
  command: EditCommand,
  triggeredByAccelerator: boolean,
  dependencies: EditCommandDependencies<Contents, Target>,
): EditCommandRoute {
  const contents = dependencies.focusedContents();
  if (!contents || contents.isDestroyed()) return "none";
  const target = triggeredByAccelerator ? null : dependencies.appRendererOf(contents);
  if (target !== null) {
    dependencies.sendToAppRenderer(target, command);
    return "renderer";
  }
  if (command === "undo") contents.undo();
  else contents.redo();
  return "native";
}

export function editMenuTemplate(
  translate: (key: AppTextKey) => string,
  platform: NodeJS.Platform,
  run: (command: EditCommand, triggeredByAccelerator: boolean) => void,
): MenuItemConstructorOptions {
  const item = (command: EditCommand, accelerator: string, visible = true): MenuItemConstructorOptions => ({
    label: translate(command === "undo" ? "menu.undo" : "menu.redo"),
    accelerator,
    visible,
    click: (_item, _window, event) => run(command, event.triggeredByAccelerator === true),
  });
  const mac = platform === "darwin";
  const redo = platform === "win32" ? "Control+Y" : "Shift+CommandOrControl+Z";
  const alternateRedo = platform === "win32" ? "Control+Shift+Z" : "Control+Y";
  return {
    label: translate("menu.edit"),
    submenu: [
      item("undo", "CommandOrControl+Z"),
      item("redo", redo),
      ...(mac ? [] : [item("redo", alternateRedo, false)]),
      { type: "separator" },
      { role: "cut" },
      { role: "copy" },
      { role: "paste" },
      ...(mac ? [{ role: "pasteAndMatchStyle" } as const] : []),
      { role: "delete" },
      { role: "selectAll" },
      ...(mac
        ? [
            { type: "separator" } as const,
            {
              label: translate("menu.speech"),
              submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }],
            } satisfies MenuItemConstructorOptions,
          ]
        : []),
    ],
  };
}
