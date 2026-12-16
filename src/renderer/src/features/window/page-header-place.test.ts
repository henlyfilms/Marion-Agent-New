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
});
