export type MarionAgentAppearance = "light" | "soft" | "dark";

const MARION_AGENT_APPEARANCE_STORAGE_KEY = "marion-code:marion-agent-appearance";

export function isMarionAgentAppearance(value: unknown): value is MarionAgentAppearance {
  return value === "light" || value === "soft" || value === "dark";
}

export function readMarionAgentAppearance(): MarionAgentAppearance | null {
  if (typeof document === "undefined") return null;
  const value = document.documentElement.dataset.marionAgent;
  return isMarionAgentAppearance(value) ? value : null;
}

export function marionAgentColorMode(appearance: MarionAgentAppearance): "light" | "dark" {
  return appearance === "dark" ? "dark" : "light";
}

export function applyMarionAgentAppearance(appearance: MarionAgentAppearance): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  try {
    window.localStorage.setItem(MARION_AGENT_APPEARANCE_STORAGE_KEY, appearance);
  } catch {}
  if (root.dataset.marionAgent === appearance) return;
  root.classList.add("no-transitions");
  root.dataset.marionAgentEmbedded = "true";
  root.dataset.marionAgent = appearance;
  delete root.dataset.themeSelected;
  void root.offsetHeight;
  requestAnimationFrame(() => {
    root.classList.remove("no-transitions");
  });
}
