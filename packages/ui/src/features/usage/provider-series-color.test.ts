import { AGENT_PROVIDERS } from "@marion/contracts/ipc";
import { expect, it } from "vitest";
import { providerSeriesColor } from "./provider-series-color";

it("gives each provider one color of its own", () => {
  const colors = [...AGENT_PROVIDERS, "local", "a-foreign-provider"].map(providerSeriesColor);
  expect(new Set(colors).size).toBe(colors.length);
});
