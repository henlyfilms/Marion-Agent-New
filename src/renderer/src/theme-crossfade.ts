import { prefersReducedMotion } from "@marion/ui/utils";

const CROSSFADE_TYPE = "theme-crossfade";

export function crossfadeTheme(apply: () => void): void {
  if (
    typeof document.startViewTransition !== "function" ||
    document.visibilityState !== "visible" ||
    prefersReducedMotion()
  ) {
    apply();
    return;
  }
  document.startViewTransition({ types: [CROSSFADE_TYPE], update: apply });
}
