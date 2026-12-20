import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
const uiModeCss = readFileSync(resolve(root, "src/renderer/src/styles/ui-mode.css"), "utf8");
const tokensCss = readFileSync(resolve(root, "packages/brand/src/tokens.css"), "utf8");

const shellCss = readFileSync(resolve(root, "src/renderer/src/styles/app-shell.css"), "utf8");
const usageCss = readFileSync(resolve(root, "src/renderer/src/features/usage/usage.css"), "utf8");
const lightCss = readFileSync(resolve(root, "packages/brand/src/tokens-light.css"), "utf8");

function luminance(css: string, token: string): number {
  const hex = new RegExp(`--marion-${token}: #([0-9a-f]{6});`, "iu").exec(css)?.[1];
  if (!hex) throw new Error(`Missing color ${token}`);
  const channel = (offset: number) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(uiModeCss);
  if (!match?.[1]) throw new Error(`missing rule ${selector}`);
  return match[1];
}

describe("Simple mode stylesheet", () => {
  it("only uses Marion tokens that the palette defines", () => {
    const defined = new Set([...tokensCss.matchAll(/(--marion-[\w-]+)\s*:/g)].map((match) => match[1]));
    const local = new Set([...uiModeCss.matchAll(/(--[\w-]+)\s*:/g)].map((match) => match[1]));
    const used = [...new Set([...uiModeCss.matchAll(/var\((--marion-[\w-]+)/g)].map((match) => match[1]))];
    expect(used.filter((token) => !defined.has(token) && !local.has(token))).toEqual([]);
  });

  it("matches the Advanced sidebar scale and glides its width on collapse", () => {
    const sidebar = rule(".simple-sidebar");
    expect(sidebar).toContain("--simple-open-width: round(down, clamp(280px, 26vw, 340px), 1px)");
    expect(sidebar).toContain("width: var(--simple-open-width)");
    expect(sidebar).toContain("transition: width var(--marion-duration-panel) var(--marion-ease-ios)");
    expect(tokensCss).toContain("--marion-duration-panel: 480ms");
    expect(tokensCss).toContain("--marion-ease-ios: cubic-bezier(0.32, 0.72, 0, 1)");
    expect(rule(".simple-sidebar.is-collapsed .simple-collapse-fade")).toContain("pointer-events: none");
    expect(rule(".simple-collapse-fade")).toContain("var(--marion-duration-label-fade)");
  });

  it("lays a page over the whole chat area, so the covered chat keeps its place", () => {
    const page = rule(".simple-main-content > .simple-page-view");
    expect(page).toContain("position: absolute");
    expect(page).toContain("inset: 0");
  });

  it("floats one Tasks, Sessions and Code switch over the agent list", () => {
    const nav = rule(".simple-sidebar-nav-row");
    expect(nav).toContain("position: absolute");
    expect(nav).toContain("grid-auto-flow: column");
    expect(rule(".simple-nav-glider")).toContain(
      "transform var(--marion-duration-toast-enter) var(--marion-ease-spring)",
    );
    expect(rule('.simple-sidebar-nav-row[data-active="code"] .simple-nav-glider')).toContain("translateX(200%)");
    expect(rule(".simple-bot-list")).toContain("padding-bottom: var(--simple-float-room)");
    expect(rule(".simple-sidebar")).toContain("--simple-float-room: 64px");
    expect(rule(".simple-sidebar.has-marion-code")).toContain("--simple-float-room: 64px");
    expect(rule(".simple-sidebar.is-collapsed.has-marion-code")).toContain("--simple-float-room: 132px");
  });

  it("sizes the chat column to the chat area, not the window", () => {
    const main = rule(".simple-main-content");
    expect(main).toContain("container-type: inline-size");
    expect(main).toContain("--conversation-sidebar-open-width: 0px");
    expect(rule(".simple-shell")).not.toContain("--conversation-sidebar-open-width");
    expect(rule(".simple-main-panes")).toContain("flex-direction: column");
  });

  it("shows the Switch to Advanced button without a resting border", () => {
    expect(uiModeCss).not.toMatch(/\.simple-mode-toggle-btn[^{]*\{[^}]*border:\s*1px/);
    expect(rule(".simple-footer-icon-btn")).toContain("border: 0");
  });

  it("never presses agent rows in on click", () => {
    expect(rule(".simple-shell .simple-bot-row:active,\n.simple-shell .simple-pinned-tile:active")).toContain(
      "transform: none",
    );
  });

  it("animates the Settings exit with the dismiss curve", () => {
    expect(rule(".simple-settings-backdrop[data-closing] .simple-settings-modal")).toContain(
      "simple-modal-exit var(--marion-duration-dismiss) var(--marion-ease-dismiss)",
    );
    expect(uiModeCss).toMatch(/@keyframes simple-modal-exit \{\s*to \{\s*opacity: 0;\s*transform: translateY\(12px\);/);
    expect(tokensCss).toContain("--marion-ease-dismiss: cubic-bezier(0.25, 0.1, 0.25, 1)");
  });

  it("clears Mac window controls in both rail states and keeps titlebar actions clickable", () => {
    expect(shellCss).toContain("--window-buttons-center: calc(23px / var(--interface-zoom, 1))");
    expect(rule(".simple-sidebar")).toContain("container-type: inline-size");
    expect(rule(".app-window.app-window-simple")).toContain("overflow: clip");
    expect(rule(".simple-sidebar-titlebar")).toContain("-webkit-app-region: drag");
    expect(rule(".simple-sidebar-titlebar button")).toContain("-webkit-app-region: no-drag");
    expect(uiModeCss).toContain("padding-inline-start: calc(var(--window-buttons-end) + var(--marion-space-2))");
    expect(uiModeCss).toContain("padding-block-start: calc(var(--window-buttons-bottom) + var(--marion-space-2))");
    expect(uiModeCss).toContain("transition-duration: var(--simple-slide-duration)");
    expect(uiModeCss).toContain("transition-delay: var(--simple-slide-delay, 0s)");
    expect(uiModeCss).toContain("padding-inline-start var(--simple-slide-duration) var(--marion-ease-ios)");
    expect(uiModeCss).toContain("@container (max-width: 332px)");
    expect(rule(".simple-sidebar-logo")).toContain("width: 18px");
    expect(rule(".simple-sidebar-toggle,\n.simple-sidebar-icon-btn")).toContain("width: var(--marion-control-sm)");
  });

  it("keeps the badge and secondary text readable in all three themes", () => {
    const badge = rule(".simple-footer-badge");
    expect(badge).toContain("color: var(--marion-text-on-solid)");
    expect(badge).toContain("background: var(--marion-danger-solid)");
    const badgeContrast =
      (luminance(tokensCss, "text-on-solid") + 0.05) / (luminance(tokensCss, "danger-solid") + 0.05);
    expect(badgeContrast).toBeGreaterThanOrEqual(4.7);
    const soft = lightCss.slice(lightCss.indexOf('[data-marion-tone="soft"]'));
    for (const palette of [tokensCss, lightCss, soft]) {
      for (const token of ["bg-frame", "bg-sidebar", "bg-canvas", "bg-sheet"]) {
        const text = luminance(palette, "text-dim");
        const surface = luminance(palette, token);
        expect((Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("uses the available panel width for the Usage period control and offsets only the footer gauge", () => {
    expect(usageCss).toContain("container: usage-filters / inline-size");
    expect(usageCss).toContain("@container usage-filters (max-width: 235px)");
    expect(usageCss).toMatch(
      /@container \(max-width: 960px\)\s*\{\s*\.agent-usage-controls \.usage-period-tabs\s*\{\s*display: none/u,
    );
    expect(rule('.simple-footer-icon-btn svg[class~="lucide-gauge"]')).toContain("translate: 0 -5%");
  });

  it("respects reduced motion", () => {
    const reduced = uiModeCss.slice(uiModeCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    for (const selector of [
      ".simple-sidebar",
      ".simple-sidebar-titlebar",
      ".simple-collapse-fade",
      "::view-transition-new(root)",
    ]) {
      expect(reduced).toContain(selector);
    }
  });
});
