import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");
const uiModeCss = readFileSync(resolve(root, "src/renderer/src/styles/ui-mode.css"), "utf8");
const tokensCss = readFileSync(resolve(root, "packages/brand/src/tokens.css"), "utf8");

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
    expect(sidebar).toContain("width: clamp(280px, 26vw, 340px)");
    expect(sidebar).toContain("transition: width var(--marion-duration-panel) var(--marion-ease-ios)");
    expect(tokensCss).toContain("--marion-duration-panel: 480ms");
    expect(tokensCss).toContain("--marion-ease-ios: cubic-bezier(0.32, 0.72, 0, 1)");
    expect(rule(".simple-sidebar.is-collapsed .simple-collapse-fade")).toContain("pointer-events: none");
    expect(rule(".simple-collapse-fade")).toContain("var(--marion-duration-label-fade)");
  });

  it("floats a transparent Tasks and Sessions bar over the agent list", () => {
    const nav = rule(".simple-sidebar-nav-row");
    expect(nav).toContain("position: absolute");
    expect(nav).toContain("inset: auto 0 0 0");
    expect(nav).toContain("background: transparent");
    expect(nav).toContain("pointer-events: none");
    const pill = rule(".simple-nav-pill-btn");
    expect(pill).toContain("pointer-events: auto");
    expect(pill).toContain("color-mix(in srgb, var(--marion-bg-sidebar) 80%, transparent)");
    expect(pill).toContain("backdrop-filter: blur(16px) saturate(1.4)");
    expect(rule(".simple-bot-list")).toContain("padding-bottom: var(--simple-float-room)");
    expect(rule(".simple-sidebar")).toContain("--simple-float-room: 64px");
    expect(rule(".simple-sidebar.has-marion-code")).toContain("--simple-float-room: 110px");
    expect(rule(".simple-sidebar.is-collapsed.has-marion-code")).toContain("--simple-float-room: 154px");
    expect(rule(".simple-nav-pill-btn.simple-nav-pill-wide")).toContain("grid-column: 1 / -1");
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

  it("animates the Settings and page exits with the dismiss curve", () => {
    expect(rule(".simple-settings-backdrop[data-closing] .simple-settings-modal")).toContain(
      "simple-modal-exit var(--marion-duration-dismiss) var(--marion-ease-dismiss)",
    );
    expect(rule(".simple-page-view[data-closing]")).toContain("simple-page-exit");
    expect(uiModeCss).toMatch(
      /@keyframes simple-modal-exit \{\s*to \{\s*opacity: 0;\s*transform: translateY\(12px\) scale\(0\.97\);/,
    );
    expect(tokensCss).toContain("--marion-ease-dismiss: cubic-bezier(0.25, 0.1, 0.25, 1)");
  });

  it("respects reduced motion", () => {
    const reduced = uiModeCss.slice(uiModeCss.lastIndexOf("@media (prefers-reduced-motion: reduce)"));
    for (const selector of [".simple-sidebar", ".simple-collapse-fade", "::view-transition-new(root)"]) {
      expect(reduced).toContain(selector);
    }
  });
});
