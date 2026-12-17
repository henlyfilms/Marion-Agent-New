import { assert, describe, it } from "@effect/vitest";

import { posixPattern } from "./searchPattern.ts";

describe("a search pattern", () => {
  it("changes to the form that grep reads", () => {
    for (const [pattern, expected] of [
      ["foo|bar", "foo|bar"],
      ["\\bexport\\s+const \\w+", "\\bexport[[:space:]]+const [[:alnum:]_]+"],
      ["\\D\\S", "[^[:digit:]][^[:space:]]"],
      ["[\\w.]+\\.ts", "[[:alnum:]_.]+\\.ts"],
      ["[\\w-.]+", "[[:alnum:]_.-]+"],
      ["[^\\d\\]]", "[^][:digit:]]"],
      ["[\\^a-z]", "[a-z^]"],
      ["[\\^]", "\\^"],
      ["[a-z0-9]{2,4}", "[a-z0-9]{2,4}"],
      ["(?:a|b)*?c", "(a|b)*c"],
      ["{ \\}", "\\{ \\}"],
      ["\\/api\\/", "/api/"],
      ["a\\tb", "a\tb"],
    ] as const) {
      assert.equal(posixPattern(pattern), expected, pattern);
    }
  });

  it("is refused when grep cannot do it", () => {
    for (const pattern of ["foo(?=bar)", "(?<name>a)", "(a)\\1", "[a", "\\", "[]", "\\p", "[\\S]"])
      assert.isUndefined(posixPattern(pattern), pattern);
  });
});
