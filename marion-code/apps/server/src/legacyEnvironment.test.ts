import { assert, it } from "@effect/vitest";

import { adoptLegacyEnvironment, marionCodeNameOfLegacyVariable } from "./legacyEnvironment.ts";

it("names the Marion Code variable for each legacy prefix", () => {
  assert.equal(marionCodeNameOfLegacyVariable("T3CODE_HOME"), "MARION_CODE_HOME");
  assert.equal(marionCodeNameOfLegacyVariable("T3_CODE_PORT"), "MARION_CODE_PORT");
  assert.equal(marionCodeNameOfLegacyVariable("T3_MCP_URL"), "MARION_CODE_MCP_URL");
  assert.equal(marionCodeNameOfLegacyVariable("T3CODE_"), undefined);
  assert.equal(marionCodeNameOfLegacyVariable("PATH"), undefined);
});

it("copies a legacy variable only when the Marion Code variable is not set", () => {
  const environment: Record<string, string | undefined> = {
    T3CODE_HOME: "/legacy-home",
    T3CODE_PORT: "1234",
    MARION_CODE_PORT: "5678",
  };
  adoptLegacyEnvironment(environment);
  assert.deepStrictEqual(environment, {
    T3CODE_HOME: "/legacy-home",
    T3CODE_PORT: "1234",
    MARION_CODE_HOME: "/legacy-home",
    MARION_CODE_PORT: "5678",
  });
});
