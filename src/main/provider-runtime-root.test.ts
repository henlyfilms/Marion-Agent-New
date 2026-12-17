import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { providerRuntimeRoot } from "./provider-runtime-manager";

describe("providerRuntimeRoot", () => {
  it("uses the shared store of the computer", () => {
    expect(providerRuntimeRoot({ appData: "/data", userDataOverride: "" })).toBe(
      join("/data", "Marion Agent Next", "provider-runtimes"),
    );
    expect(providerRuntimeRoot({ appData: "/data", userDataOverride: "", developmentStore: " " })).toBe(
      join("/data", "Marion Agent Next", "provider-runtimes"),
    );
  });

  it("gives a development run its own store", () => {
    expect(providerRuntimeRoot({ appData: "/data", userDataOverride: "", developmentStore: "/copy/runtimes" })).toBe(
      resolve("/copy/runtimes"),
    );
  });

  it("keeps the store of an explicit user data folder first", () => {
    expect(
      providerRuntimeRoot({ appData: "/data", userDataOverride: "/profile", developmentStore: "/copy/runtimes" }),
    ).toBe(join(resolve("/profile"), "provider-runtimes"));
  });
});
