import { assert, describe, it } from "@effect/vitest";

import { signInReturnScript } from "./signInReturn.ts";

describe("sign-in return", () => {
  it("looks for the port the way Linux lists it", () => {
    assert.include(signInReturnScript(1455), ':05AF [0-9A-F]+:[0-9A-F]+ 0A"');
    assert.include(signInReturnScript(443), ":01BB ");
  });

  it("can stand between single quotes", () => {
    assert.notInclude(signInReturnScript(44_389), "'");
  });
});
