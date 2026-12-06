import { insideOverlay } from "../window/workspace-shortcuts";

export interface RecentScreenshotsShortcutOptions {
  matches: (event: KeyboardEvent) => boolean;
  covered: () => boolean;
  open: () => boolean;
}

export function screenshotsPlatform(appPlatform: string | undefined, devicePlatform: () => string): string {
  return appPlatform ?? devicePlatform();
}

export function createRecentScreenshotsKeyHandler(
  options: RecentScreenshotsShortcutOptions,
): (event: KeyboardEvent) => void {
  return (event) => {
    if (event.defaultPrevented || event.repeat || options.covered()) return;
    if (!options.matches(event) || insideOverlay(event.target)) return;
    if (!options.open()) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
