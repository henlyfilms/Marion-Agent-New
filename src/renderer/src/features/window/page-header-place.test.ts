import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "window.css"), "utf8");

describe("page title in Advanced mode", () => {
  it("starts after the Back and Forward buttons, so the title and its drag area do not cover them", () => {
    const selector = '[data-window-page-kind="titled"] > .window-page .page-header {';
    const start = css.indexOf(selector);
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf("}", start));
    expect(rule).toContain("margin-inline-start: var(--top-row-tabs-start");
  });

  it("draws the Back and Forward buttons above the open page", () => {
    const frame =
      '.app-window > .window-rail:not([hidden]) ~ .app-frame-edge:not([data-window-page-kind="agents"]) > .sidebar {';
    const start = css.indexOf(frame);
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(start, css.indexOf("}", start))).toContain("z-index: 2");
  });

  it("lets the desktop app sessions take clicks", () => {
    expect(css).toMatch(/\.sessions-scroll,\s+\.external-sessions\s+\) \{\s+pointer-events: auto;/);
  });
});
