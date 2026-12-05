import type { EditCommand } from "@marion/contracts/ipc";

export type EditShortcutPlatform = "mac" | "other";

export interface EditShortcutKey {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  isComposing?: boolean;
}

export interface EditSurface {
  owns: (element: Element | null) => boolean;
  run: (command: EditCommand) => string | null;
}

export type EditCommandSource = "shortcut" | "menu";

export type EditCommandOutcome = "app" | "native" | "none";

export interface EditRouterDependencies {
  surfaces: () => readonly EditSurface[];
  activeElement: () => Element | null;
  isEditable: (element: Element | null) => boolean;
  nativeEdit: (command: EditCommand) => void;
  notify: (message: string) => void;
}

function pressed(key: EditShortcutKey, letter: "z" | "y"): boolean {
  return key.key.toLowerCase() === letter || key.code === `Key${letter.toUpperCase()}`;
}

export function editShortcutCommand(key: EditShortcutKey, platform: EditShortcutPlatform): EditCommand | null {
  if (key.isComposing || key.altKey) return null;
  if (platform === "mac") {
    if (!key.metaKey || key.ctrlKey || !pressed(key, "z")) return null;
    return key.shiftKey ? "redo" : "undo";
  }
  if (!key.ctrlKey || key.metaKey) return null;
  if (pressed(key, "z")) return key.shiftKey ? "redo" : "undo";
  if (pressed(key, "y") && !key.shiftKey) return "redo";
  return null;
}

export function routeEditCommand(
  command: EditCommand,
  source: EditCommandSource,
  dependencies: EditRouterDependencies,
): EditCommandOutcome {
  const active = dependencies.activeElement();
  const surface = dependencies.surfaces().find((candidate) => candidate.owns(active));
  const message = surface?.run(command) ?? null;
  if (message !== null) {
    dependencies.notify(message);
    return "app";
  }
  if (source === "shortcut") return "native";
  if (!dependencies.isEditable(active)) return "none";
  dependencies.nativeEdit(command);
  return "native";
}

const surfaces: EditSurface[] = [];

export function registerEditSurface(surface: EditSurface): () => void {
  surfaces.unshift(surface);
  return () => {
    const index = surfaces.indexOf(surface);
    if (index !== -1) surfaces.splice(index, 1);
  };
}

export function registeredEditSurfaces(): readonly EditSurface[] {
  return surfaces;
}
