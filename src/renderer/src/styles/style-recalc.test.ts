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

function withoutArguments(selector: string): string {
  let depth = 0;
  let outer = "";
  for (const character of selector) {
    if (character === ")") depth -= 1;
    if (depth === 0 && character !== ")") outer += character;
    if (character === "(") depth += 1;
  }
  return outer;
}

function restylesEveryElementOfAType(selector: string): boolean {
  if (!selector.includes(":has(")) return false;
  const outer = withoutArguments(selector).trim();
  if (/:has\($/.test(outer)) return false;
  return /(^|[\s>+~])([a-z][\w-]*|\*)$/.test(outer);
}

describe("style recalculation", () => {
  it("finds a :has() rule that ends in a bare element", () => {
    expect(restylesEveryElementOfAType(".row:has(> .name) > .badge > span")).toBe(true);
    expect(restylesEveryElementOfAType(".row:has(> span) > .badge")).toBe(false);
    expect(restylesEveryElementOfAType(".row > .badge > span")).toBe(false);
  });

  it("reads each selector of a nested rule", () => {
    const css = "@media (hover: hover) { .a:has(> .b, > .c) > span, .d { color: red; } }";
    expect(selectorsOf(css)).toEqual([".a:has(> .b, > .c) > span", ".d"]);
  });

  it("has no :has() rule that ends in a bare element, because each new chat row then restyles the whole page", () => {
    const slow: string[] = [];
    for (const file of [...styleSheets("src/renderer/src"), ...styleSheets("packages/ui/src")]) {
      for (const selector of selectorsOf(readFileSync(file, "utf8")))
        if (restylesEveryElementOfAType(selector)) slow.push(`${file.slice(root.length + 1)}: ${selector}`);
    }
    expect(slow).toEqual([]);
  });
});
