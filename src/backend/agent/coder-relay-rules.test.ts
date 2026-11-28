import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  CODER_PROVIDERS,
  type CoderProviderState,
  coderNeedsApproval,
  coderRunLabel,
  decideCoderRun,
  resolveCoderFolder,
} from "./coder-relay-rules";

const READY: CoderProviderState = {
  status: { id: "claude", state: "available", message: null },
  limited: false,
  resetsAt: null,
};

describe("decideCoderRun", () => {
  it("uses the owner defaults for each provider", () => {
    expect(decideCoderRun({ provider: "claude" }, READY)).toEqual({
      kind: "run",
      provider: "claude",
      model: "claude-opus-5-5",
      effort: "medium",
    });
    expect(decideCoderRun({ provider: "codex" }, READY)).toMatchObject({ model: "gpt-6.2-sol", effort: "medium" });
    expect(decideCoderRun({ provider: "gemini" }, READY)).toMatchObject({ model: "gemini-4-neon", effort: "medium" });
  });

  it("keeps the model and effort that the agent asks for", () => {
    expect(decideCoderRun({ provider: "codex", model: "gpt-6.2-mini", effort: "high" }, READY)).toEqual({
      kind: "run",
      provider: "codex",
      model: "gpt-6.2-mini",
      effort: "high",
    });
  });

  it.each([
    ["signed-out", { ...READY, status: { id: "claude" as const, state: "sign-in-required" as const, message: null } }],
    ["not-installed", { ...READY, status: { id: "claude" as const, state: "not-installed" as const, message: null } }],
    ["off", { ...READY, status: { id: "claude" as const, state: "available" as const, message: null, off: true } }],
    ["unavailable", { ...READY, status: undefined }],
    ["limited", { ...READY, limited: true, resetsAt: Date.UTC(2026, 10, 28, 18) }],
  ])("refuses a %s provider and never names another one", (reason, state) => {
    for (const provider of CODER_PROVIDERS) {
      const decision = decideCoderRun({ provider }, state);
      expect(decision).toMatchObject({ kind: "refuse", provider, reason });
      if (decision.kind !== "refuse") continue;
      expect(decision.message).toContain("does not switch to another provider");
    }
  });

  it("gives the reset time of a provider at its limit", () => {
    const decision = decideCoderRun(
      { provider: "claude" },
      { ...READY, limited: true, resetsAt: Date.UTC(2026, 10, 28, 18) },
    );
    expect(decision.kind === "refuse" && decision.message).toContain("2026-11-28T18:00:00.000Z");
  });
});

describe("resolveCoderFolder", () => {
  const roots = {
    workspace: "/Users/henly/Marion/agents/quinn",
    granted: ["/Users/henly/Code/Marion Agent", "/Users/henly/Sites"],
  };

  it("accepts a path inside a granted folder or the workspace", () => {
    expect(resolveCoderFolder("/Users/henly/Code/Marion Agent/src", roots)).toEqual({
      folder: "/Users/henly/Code/Marion Agent/src",
    });
    expect(resolveCoderFolder("/Users/henly/Marion/agents/quinn", roots)).toEqual({
      folder: "/Users/henly/Marion/agents/quinn",
    });
  });

  it("accepts the name of a granted folder", () => {
    expect(resolveCoderFolder("marion agent", roots)).toEqual({ folder: "/Users/henly/Code/Marion Agent" });
  });

  it.each([
    ["/Users/henly/Code/Other", "not given"],
    ["/Users/henly/Code/Marion Agent/../Other", "not given"],
    ["Code/Marion Agent", "absolute path"],
    ["Downloads", "No folder named"],
    ["", "Name a folder"],
  ])("refuses %s", (requested, text) => {
    const resolved = resolveCoderFolder(requested, roots);
    expect("error" in resolved && resolved.error).toContain(text);
  });

  it("expands ~ to the home folder", () => {
    const resolved = resolveCoderFolder("~/Sites/blog", { workspace: "/w", granted: [`${homedir()}/Sites`] });
    expect(resolved).toEqual({ folder: `${homedir()}/Sites/blog` });
  });
});

describe("coderNeedsApproval", () => {
  const folder = "/Users/henly/Code/Marion Agent";

  it("asks the first time in a folder and not again", () => {
    expect(coderNeedsApproval({ folder, approvedFolders: new Set(), fullAccess: false, alwaysAsk: false })).toBe(true);
    expect(
      coderNeedsApproval({ folder, approvedFolders: new Set([folder]), fullAccess: false, alwaysAsk: false }),
    ).toBe(false);
  });

  it("does not ask an agent with full access", () => {
    expect(coderNeedsApproval({ folder, approvedFolders: new Set(), fullAccess: true, alwaysAsk: false })).toBe(false);
  });

  it("always asks when the always-ask rules match, also with full access", () => {
    expect(coderNeedsApproval({ folder, approvedFolders: new Set([folder]), fullAccess: true, alwaysAsk: true })).toBe(
      true,
    );
  });
});

describe("coderRunLabel", () => {
  it("labels a second run in the same folder", () => {
    const folder = "/Users/henly/Code/Marion Agent";
    expect(coderRunLabel("codex", folder, [])).toEqual({ label: "Codex in Marion Agent", sameFolder: 0 });
    expect(coderRunLabel("claude", folder, [{ folder }, { folder: "/elsewhere" }])).toEqual({
      label: "Claude Code in Marion Agent (run 2 in this folder)",
      sameFolder: 1,
    });
  });
});
