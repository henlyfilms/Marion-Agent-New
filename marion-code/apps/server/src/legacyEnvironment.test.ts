import { assert, it } from "@effect/vitest";

import {
  adoptLegacyEnvironment,
  marionCodeNameOfLegacyVariable,
  restoreEmptyGitValues,
} from "./legacyEnvironment.ts";

it("restores only missing Git values dropped on embedded utility process launch", () => {
  const environment: NodeJS.ProcessEnv = {
    MARION_CODE_EMBEDDED: "1",
    MARION_CODE_EMPTY_GIT_VALUES: "GIT_CONFIG_VALUE_0,GIT_CONFIG_VALUE_1,PATH,GIT_CONFIG_VALUE_BAD",
    GIT_CONFIG_VALUE_1: "configured",
  };
  restoreEmptyGitValues(environment);
  assert.deepStrictEqual(environment, {
    MARION_CODE_EMBEDDED: "1",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_VALUE_1: "configured",
  });
  const standalone: NodeJS.ProcessEnv = { MARION_CODE_EMPTY_GIT_VALUES: "GIT_CONFIG_VALUE_0" };
  restoreEmptyGitValues(standalone);
  assert.deepStrictEqual(standalone, {});
});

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
