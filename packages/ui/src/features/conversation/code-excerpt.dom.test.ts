import { describe, expect, it } from "vitest";
import { codeExcerpt } from "./code-excerpt";

describe("codeExcerpt", () => {
  it("shows the node and edge labels of a Mermaid diagram", () => {
    const code = 'flowchart LR\n  A["Product QA"] -->|checks| B(Evidence review)\n  B --> C{Release}';
    expect(codeExcerpt("mermaid", code)).toEqual({
      kind: "mermaid",
      words: "Product QA, Evidence review, checks, Release",
    });
  });

  it("shows the visible text of an HTML card", () => {
    const code = "<style>h1{color:red}</style><h1>Launch status</h1><p>QA ready</p><script>alert(1)</script>";
    expect(codeExcerpt("html", code)).toEqual({ kind: "html", words: "Launch status QA ready" });
  });

  it("shows the first line of other code and clips long text", () => {
    expect(codeExcerpt("ts", "\n\nconst ready = true;\nnext();")).toEqual({
      kind: "code",
      words: "const ready = true;",
    });
    expect(codeExcerpt(undefined, "x".repeat(200)).words).toHaveLength(90);
  });
});
