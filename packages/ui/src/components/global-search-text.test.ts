import { describe, expect, it } from "vitest";
import { plainSearchText, snippetAround } from "./global-search-text";

describe("plainSearchText", () => {
  it("keeps the code of a fenced block and drops the fence", () => {
    expect(plainSearchText("Run this:\n```bash\nbun run dev\n```\nthen check.")).toBe(
      "Run this: bun run dev then check.",
    );
  });

  it("drops an open fence of an unfinished block", () => {
    expect(plainSearchText("Start\n```ts\nconst a = 1;")).toBe("Start const a = 1;");
  });

  it("drops HTML tags and reads entities", () => {
    expect(plainSearchText('<div class="card"><h2>Launch status</h2><p>QA ready &amp; done</p></div>')).toBe(
      "Launch status QA ready & done",
    );
  });

  it("drops table pipes and separator rows", () => {
    expect(plainSearchText("| Workstream | Owner |\n| --- | --- |\n| Product QA | @Builder |")).toBe(
      "Workstream Owner Product QA @Builder",
    );
  });

  it("drops markdown marks", () => {
    expect(plainSearchText("## Plan\n- **Ship** the [notes](https://example.com) `today`")).toBe(
      "Plan Ship the notes today",
    );
  });

  it("gives a snippet without fences around the match", () => {
    const text = plainSearchText(
      `Intro line that is long enough to cut.\n\`\`\`html\n<p>release checklist</p>\n\`\`\``,
    );
    expect(snippetAround(text, "checklist")).toBe("…is long enough to cut. release checklist");
  });
});
