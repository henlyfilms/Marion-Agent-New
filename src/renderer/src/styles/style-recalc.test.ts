import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../../..");

function styleSheets(folder: string): string[] {
  return readdirSync(join(root, folder), { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".css"))
    .map((path) => join(root, folder, path));
}

function selectorsOf(css: string): string[] {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g);
  return [...rules].flatMap(([, prelude = ""]) => (prelude.trim().startsWith("@") ? [] : splitSelectors(prelude)));
}

function splitSelectors(prelude: string): string[] {
  const selectors = [""];
  let depth = 0;
  for (const character of prelude) {
    if (character === "(") depth += 1;
    if (character === ")") depth -= 1;
    if (character === "," && depth === 0) selectors.push("");
    else selectors[selectors.length - 1] += character;
  }
  return selectors.map((selector) => selector.trim());
}

function subjectStart(selector: string): number {
  let depth = 0;
  for (let index = selector.length - 1; index >= 0; index -= 1) {
    const character = selector[index] ?? "";
    if (character === ")" || character === "]") depth += 1;
    if (character === "(" || character === "[") depth -= 1;
    if (depth === 0 && /[\s>+~]/.test(character)) return index + 1;
  }
  return 0;
}

function restylesTheWholePage(selector: string): boolean {
  const start = subjectStart(selector);
  return selector.slice(0, start).includes(":has(") && !/[.#[]|:(is|where)\(/.test(selector.slice(start));
}

describe("style recalculation", () => {
  it("finds a :has() rule that ends without a class", () => {
    expect(restylesTheWholePage(".row:has(> .name) > .badge > span")).toBe(true);
    expect(restylesTheWholePage(".row:has(a:focus-visible) > :first-child::before")).toBe(true);
    expect(restylesTheWholePage(".row:has(> span) > .badge")).toBe(false);
    expect(restylesTheWholePage(".row > .badge > span")).toBe(false);
    expect(restylesTheWholePage(".menu > span:not(:has(svg))")).toBe(false);
  });

  it("reads each selector of a nested rule", () => {
    const css = "@media (hover: hover) { .a:has(> .b, > .c) > span, .d { color: red; } }";
    expect(selectorsOf(css)).toEqual([".a:has(> .b, > .c) > span", ".d"]);
  });

  it("has no :has() rule that ends without a class, because each new chat row then restyles the whole page", () => {
    const slow: string[] = [];
    for (const file of [...styleSheets("src/renderer/src"), ...styleSheets("packages/ui/src")]) {
      for (const selector of selectorsOf(readFileSync(file, "utf8")))
        if (restylesTheWholePage(selector)) slow.push(`${file.slice(root.length + 1)}: ${selector}`);
    }
    expect(slow).toEqual([]);
  });
});
