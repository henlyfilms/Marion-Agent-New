import type { AppThemePalette } from "@marion/contracts/app-appearance";

function clear(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}

function mix(color: string, other: string, percent: number): string {
  return `color-mix(in srgb, ${color}, ${other} ${percent}%)`;
}

function paletteTokens({ scheme, colors }: AppThemePalette): Record<string, string> {
  const raised = scheme === "light" ? mix(colors.canvas, "#ffffff", 70) : colors.surface;
  const tabsBar = scheme === "light" ? mix(colors.canvas, colors.surface, 30) : colors.surface;
  return {
    "--marion-bg-canvas": colors.canvas,
    "--marion-bg-canvas-clear": clear(colors.canvas, 0),
    "--marion-bg-frame": colors.frame,
    "--marion-bg-sidebar": colors.sidebar,
    "--marion-bg-native-sidebar": colors.sidebar,
    "--marion-bg-sheet": raised,
    "--marion-bg-sheet-inset": colors.frame,
    "--marion-bg-grouped": raised,
    "--marion-bg-surface": raised,
    "--marion-bg-surface-raised": mix(raised, colors.text, 3),
    "--marion-bg-control": raised,
    "--marion-bg-control-hover": mix(raised, colors.text, 4),
    "--marion-bg-control-active": mix(raised, colors.text, 8),
    "--marion-tabs-bar-bg": tabsBar,
    "--marion-tabs-pill-bg": scheme === "light" ? raised : mix(colors.surface, colors.text, 8),
    "--marion-marketplace-detail-bg": colors.frame,
    "--marion-bg-overlay": clear(colors.canvas, 92),
    "--marion-bg-glass": clear(raised, 76),
    "--marion-scroll-edge-overlay": clear(colors.canvas, 72),

    "--marion-border": clear(colors.border, 35),
    "--marion-border-strong": clear(colors.border, 50),
    "--marion-border-grouped": colors.border,
    "--marion-dialog-ring": clear(colors.border, 70),
    "--marion-image-outline": clear(colors.border, 60),
    "--marion-hover": clear(colors.text, 5),

    "--marion-text-primary": colors.text,
    "--marion-text-secondary": mix(colors.text, colors.textMuted, 25),
    "--marion-text-muted": colors.textMuted,
    "--marion-text-dim": mix(colors.textMuted, colors.canvas, 30),
    "--marion-text-placeholder": colors.textMuted,
    "--marion-text-readable": colors.textMuted,
    "--marion-text-grouped-secondary": colors.textMuted,
    "--marion-settings-text-muted": colors.textMuted,

    "--marion-surface-light": colors.text,
    "--marion-text-on-light": colors.canvas,
    "--marion-text-muted-on-light": clear(colors.canvas, 64),
    "--marion-text-dim-on-light": clear(colors.canvas, 40),
    "--marion-border-on-light": clear(colors.canvas, 16),

    "--marion-accent": colors.accent,
    "--marion-accent-hover": mix(colors.accent, colors.text, 15),
    "--marion-accent-text": colors.accent,
    "--marion-accent-soft": clear(colors.accent, 16),
    "--marion-accent-strong": clear(colors.accent, 34),
    "--marion-text-on-accent": colors.accentForeground,

    "--marion-success": colors.success,
    "--marion-success-text": colors.success,
    "--marion-success-soft": clear(colors.success, 14),
    "--marion-success-wash": clear(colors.success, 6),
    "--marion-warning": colors.warning,
    "--marion-warning-text": colors.warning,
    "--marion-warning-soft": clear(colors.warning, 14),
    "--marion-danger": colors.danger,
    "--marion-danger-hover": mix(colors.danger, colors.text, 15),
    "--marion-danger-text": colors.danger,
    "--marion-danger-soft": clear(colors.danger, 14),
    "--marion-danger-soft-hover": clear(colors.danger, 22),
    "--marion-danger-focus": clear(colors.danger, 36),
    "--marion-danger-border": clear(colors.danger, 45),
  };
}

let applied: string[] = [];

export function applyThemePalette(palette: AppThemePalette | null): void {
  const style = document.documentElement.style;
  for (const name of applied) style.removeProperty(name);
  applied = [];
  if (palette === null) return;
  for (const [name, value] of Object.entries(paletteTokens(palette))) {
    style.setProperty(name, value);
    applied.push(name);
  }
}
