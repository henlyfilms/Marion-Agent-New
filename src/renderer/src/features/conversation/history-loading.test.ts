import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("gives the loading note for older messages no height, because the rows would jump when the page arrives", () => {
  const css = readFileSync("packages/ui/src/features/conversation/styles/timeline.css", "utf8");
  const rule = (name: string) => css.split(`.${name} {`)[1]?.split("}")[0] ?? "";
  const height = /min-height: (\d+)px/.exec(rule("conversation-history-status"))?.[1];
  expect(height).toBeDefined();
  expect(rule("conversation-history-loading")).toContain(`margin-block-end: -${height}px`);
});
