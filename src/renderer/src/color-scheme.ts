import { type AppAppearance, appearanceColorScheme } from "@marion/contracts/app-appearance";

const LIGHT_QUERY = "(prefers-color-scheme: light)";

function applyAppearance(appearance: Exclude<AppAppearance, "system">): void {
  const root = document.documentElement;
  root.dataset.marionColorScheme = appearanceColorScheme(appearance);
  if (appearance === "soft") root.dataset.marionTone = "soft";
  else delete root.dataset.marionTone;
}

export function syncColorScheme(choice: () => AppAppearance) {
  const query = window.matchMedia(LIGHT_QUERY);
  const refresh = () => {
    const appearance = choice();
    applyAppearance(appearance === "system" ? (query.matches ? "light" : "dark") : appearance);
  };
  refresh();
  query.addEventListener("change", refresh);
  return {
    refresh,
    stop() {
      query.removeEventListener("change", refresh);
      delete document.documentElement.dataset.marionColorScheme;
      delete document.documentElement.dataset.marionTone;
    },
  };
}
