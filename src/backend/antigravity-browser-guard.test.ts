import { delimiter } from "node:path";
import { describe, expect, it } from "vitest";
import { NO_BROWSER_SSH_CONNECTION } from "./browser-launch-guard";
import { antigravityKeyOptions, type ProviderClientContext, requireProviderDriver } from "./provider-drivers";

function context(overrides: Partial<ProviderClientContext> = {}): ProviderClientContext {
  return { apiKey: () => null, customProviders: () => [], mcpServers: () => [], ...overrides };
}

describe("Antigravity ACP browser guard", () => {
  it("starts background agy acp processes with browser launches blocked", () => {
    const options = antigravityKeyOptions(
      context({ agentEnvironment: () => ({ PATH: "/marion/tools:/usr/bin", MARION_AGENT: "1" }) }),
      true,
      { launchPath: "/cli/bin" },
    );
    const env = options.extraEnv();
    expect(env.SSH_CONNECTION).toBe(NO_BROWSER_SSH_CONNECTION);
    expect(env.NO_OPEN_BROWSER).toBe("1");
    expect(env.MARION_AGENT).toBe("1");
    if (process.platform !== "win32") {
      expect(env.BROWSER).toBe("/usr/bin/false");
      const [shim, ...rest] = (env.PATH ?? "").split(delimiter);
      expect(shim).toMatch(/marion-no-browser-/u);
      expect(rest.join(delimiter)).toBe("/marion/tools:/usr/bin");
    }
  });

  it("also guards profile generation processes that have no agent environment", () => {
    const env = antigravityKeyOptions(context(), false, { launchPath: "/cli/bin" }).extraEnv();
    expect(env.SSH_CONNECTION).toBe(NO_BROWSER_SSH_CONNECTION);
    expect(env.NO_OPEN_BROWSER).toBe("1");
    if (process.platform !== "win32") expect(env.PATH?.split(delimiter).at(-1)).toBe("/cli/bin");
  });

  it("leaves the explicit, owner-started Google sign-in free to open the browser", () => {
    const signIn = requireProviderDriver("antigravity").signIn;
    expect(signIn.kind).toBe("acp-authenticate");
    const env = signIn.kind === "acp-authenticate" ? (signIn.env ?? {}) : {};
    expect(env.NO_OPEN_BROWSER).toBeUndefined();
    expect(env.BROWSER).toBeUndefined();
  });
});
