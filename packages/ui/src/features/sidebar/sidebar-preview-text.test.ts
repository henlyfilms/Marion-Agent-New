import { describe, expect, it } from "vitest";
import { stripMarkdownPreview } from "./sidebar-preview-text";

describe("stripMarkdownPreview", () => {
  it.each([
    ["**bold** wins", "bold wins"],
    ["say _italic_ now", "say italic now"],
    ["run `bun test` first", "run bun test first"],
    ["### Heading\nbody", "Heading body"],
    ["see [label](https://example.com/x)", "see label"],
    ["![chart](https://example.com/c.png) attached", "chart attached"],
    ["> quoted reply", "quoted reply"],
    ["- one\n* two\n+ three", "one two three"],
    ["```ts\nconst x = 1;\n```\nDone", "Done"],
    ["~~old~~ value", "old value"],
  ])("strips %j", (input, expected) => {
    expect(stripMarkdownPreview(input)).toBe(expected);
  });

  it("strips every token in one mixed preview", () => {
    expect(stripMarkdownPreview("Sent **GO** QA sign-off for `v0.81.11`")).toBe("Sent GO QA sign-off for v0.81.11");
    expect(stripMarkdownPreview("### Ready\n- See [PR #31](https://example.com) and _notes_")).toBe(
      "Ready See PR #31 and notes",
    );
  });

  it("keeps plain text and identifiers with inner underscores", () => {
    expect(stripMarkdownPreview("Edit snake_case_name in a*b")).toBe("Edit snake_case_name in a*b");
  });
});
