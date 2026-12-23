import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL_DEFAULTS } from "@marion/contracts/ipc";
import { afterEach, describe, expect, it } from "vitest";
import {
  CODER_PROVIDERS,
  type CoderProviderState,
  checkCoderModel,
  coderCandidateRoute,
  coderDefaultsFrom,
  coderEffortFor,
  coderFolderAccess,
  coderModelFits,
  coderNeedsApproval,
  coderRunLabel,
  decideCoderRun,
  normalizeCoderModel,
  type RealPath,
  resolveCoderFolder,
} from "./coder-relay-rules";

const lexicalPath: RealPath = (path) => path;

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
      model: "claude-opus-5-6",
      effort: "medium",
    });
    expect(decideCoderRun({ provider: "codex" }, READY)).toMatchObject({ model: "gpt-6.3-astra", effort: "medium" });
    expect(decideCoderRun({ provider: "gemini" }, READY)).toMatchObject({ model: "gemini-4-neon", effort: "medium" });
  });

  it("uses the saved default model and effort of each provider for Builder runs", () => {
    const defaults = coderDefaultsFrom({
      ...DEFAULT_MODEL_DEFAULTS,
      providers: {
        codex: { model: "gpt-6.2-astra", effort: "xhigh" },
        antigravity: { model: "gemini-3.8-flash", effort: "minimal" },
        claude: { model: "claude-sonnet-5-5", effort: "max" },
      },
    });
    expect(decideCoderRun({ provider: "claude" }, READY, defaults)).toMatchObject({
      model: "claude-sonnet-5-5",
      effort: "max",
    });
    expect(decideCoderRun({ provider: "codex" }, READY, defaults)).toMatchObject({
      model: "gpt-6.2-astra",
      effort: "xhigh",
    });
    expect(decideCoderRun({ provider: "gemini" }, READY, defaults)).toMatchObject({
      model: "gemini-3.8-flash",
      effort: "low",
    });
    expect(
      decideCoderRun({ provider: "codex", model: "gpt-6.2-sol", effort: "medium" }, READY, defaults),
    ).toMatchObject({
      model: "gpt-6.2-sol",
      effort: "medium",
    });
  });

  it("runs quota fallback candidates on the fixed chain at Medium, not the saved defaults", () => {
    const defaults = coderDefaultsFrom({
      ...DEFAULT_MODEL_DEFAULTS,
      providers: {
        codex: { model: "gpt-6.2-astra", effort: "xhigh" },
        antigravity: { model: "gemini-3.8-flash", effort: "low" },
        claude: { model: "claude-opus-5-5", effort: "max" },
      },
    });
    const request = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "high" as const };
    expect(coderCandidateRoute("codex", request, defaults)).toEqual({ model: "gpt-6.2-sol", effort: "high" });
    expect(coderCandidateRoute("gemini", request, defaults)).toEqual({ model: "gemini-4-neon", effort: "medium" });
    expect(coderCandidateRoute("claude", request, defaults)).toEqual({
      model: "claude-sonnet-5-5",
      effort: "medium",
    });
    expect(coderCandidateRoute("codex", { provider: "claude" }, defaults)).toEqual({
      model: "gpt-6.2-astra",
      effort: "medium",
    });
  });

  it("ignores a saved default model from another provider family", () => {
    const defaults = coderDefaultsFrom({
      ...DEFAULT_MODEL_DEFAULTS,
      providers: {
        codex: { model: "claude-opus-5-5", effort: "medium" },
        antigravity: { model: "claude-opus-5-5", effort: "medium" },
        claude: { model: "gemini-4-neon", effort: "medium" },
      },
    });
    expect(defaults.gemini.model).toBe("gemini-4-neon");
    expect(defaults.codex.model).toBe("gpt-6.3-astra");
    expect(defaults.claude.model).toBe("claude-opus-5-6");
    expect(coderModelFits("codex", "gpt-5.3-codex")).toBe(true);
    expect(coderModelFits("gemini", "Gemini-3.8-flash")).toBe(true);
    expect(coderModelFits("gemini", "claude-opus-5-5")).toBe(false);
  });

  it.each([
    ["claude", "none", "low"],
    ["claude", "minimal", "low"],
    ["claude", "xhigh", "xhigh"],
    ["claude", "max", "max"],
    ["claude", "ultra", "max"],
    ["codex", "none", "minimal"],
    ["codex", "minimal", "minimal"],
    ["codex", "xhigh", "xhigh"],
    ["codex", "max", "xhigh"],
    ["codex", "ultra", "xhigh"],
    ["gemini", "minimal", "low"],
    ["gemini", "xhigh", "high"],
    ["gemini", "medium", "medium"],
  ] as const)("gives %s the nearest supported effort for %s", (provider, saved, expected) => {
    expect(coderEffortFor(provider, saved)).toBe(expected);
    const defaults = coderDefaultsFrom({
      ...DEFAULT_MODEL_DEFAULTS,
      providers: {
        codex: { model: "gpt-6.2-sol", effort: saved },
        antigravity: { model: "gemini-4-neon", effort: saved },
        claude: { model: "claude-opus-5-5", effort: saved },
      },
    });
    expect(defaults[provider].effort).toBe(expected);
    expect(decideCoderRun({ provider, effort: "max" }, READY).kind).toBe("run");
  });

  it("maps an agent-requested effort to one the coder CLI accepts", () => {
    expect(decideCoderRun({ provider: "codex", effort: "max" }, READY)).toMatchObject({ effort: "xhigh" });
    expect(decideCoderRun({ provider: "claude", effort: "minimal" }, READY)).toMatchObject({ effort: "low" });
    expect(decideCoderRun({ provider: "claude", effort: "xhigh" }, READY)).toMatchObject({ effort: "xhigh" });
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

const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5[1m]", "claude-opus-5"];

describe("checkCoderModel", () => {
  it("maps the names the owner writes to the exact Claude id", () => {
    for (const name of ["Opus 5.5", "opus-5.5", "claude-opus-5.5", "Claude Opus 5.5", "claude_opus_5_5"])
      expect(checkCoderModel("claude", name, CLAUDE_MODELS)).toEqual({ model: "claude-opus-5-5" });
    expect(normalizeCoderModel("codex", " GPT-6.2-Sol ")).toBe("gpt-6.2-sol");
  });

  it("accepts a well-formed id when the model list only has aliases", () => {
    expect(checkCoderModel("claude", "Opus 5.5", ["opus", "sonnet[1m]", "default"])).toEqual({
      model: "claude-opus-5-5",
    });
  });

  it("refuses an older Claude id that is not a current model and lists the current ids", () => {
    const check = checkCoderModel("claude", "claude-opus-4-5", CLAUDE_MODELS);
    expect(check).toEqual({ refusal: expect.stringContaining("claude-opus-5-5, claude-sonnet-5-5") });
    expect(check).toEqual({ refusal: expect.stringContaining('no current model "claude-opus-4-5"') });
  });

  it("does not take Opus 5 for Opus 5.5, and accepts variant and dated ids", () => {
    expect(checkCoderModel("claude", "claude-opus-5", CLAUDE_MODELS)).toEqual({ model: "claude-opus-5" });
    expect(checkCoderModel("claude", "claude-haiku-5-5", CLAUDE_MODELS)).toEqual({ model: "claude-haiku-5-5" });
    expect(checkCoderModel("claude", "claude-opus-5-5-20261101", CLAUDE_MODELS)).toEqual({
      model: "claude-opus-5-5-20261101",
    });
    expect(checkCoderModel("claude", "claude-opus-5-6", CLAUDE_MODELS)).toHaveProperty("refusal");
  });

  it("refuses a model of another provider and keeps the default when no model is given", () => {
    expect(checkCoderModel("claude", "gpt-6.2-sol", CLAUDE_MODELS)).toHaveProperty("refusal");
    expect(checkCoderModel("claude", undefined, CLAUDE_MODELS)).toEqual({ model: undefined });
    expect(checkCoderModel("claude", "  ", CLAUDE_MODELS)).toEqual({ model: undefined });
  });

  it("passes a bare family name to the CLI as its alias", () => {
    expect(checkCoderModel("claude", "Opus", CLAUDE_MODELS)).toEqual({ model: "opus" });
    expect(checkCoderModel("claude", "claude-sonnet", CLAUDE_MODELS)).toEqual({ model: "sonnet" });
  });

  it("accepts a fitting id when the model list is not known yet", () => {
    expect(checkCoderModel("claude", "claude-opus-4-5", [])).toEqual({ model: "claude-opus-4-5" });
  });
});

describe("resolveCoderFolder", () => {
  const roots = {
    workspace: "/Users/henly/Marion/agents/quinn",
    granted: ["/Users/henly/Code/Marion Agent", "/Users/henly/Sites"],
  };

  it("accepts a path inside a granted folder or the workspace", () => {
    expect(resolveCoderFolder("/Users/henly/Code/Marion Agent/src", roots, lexicalPath)).toEqual({
      folder: "/Users/henly/Code/Marion Agent/src",
    });
    expect(resolveCoderFolder("/Users/henly/Marion/agents/quinn", roots, lexicalPath)).toEqual({
      folder: "/Users/henly/Marion/agents/quinn",
    });
  });

  it("accepts the name of a granted folder", () => {
    expect(resolveCoderFolder("marion agent", roots, lexicalPath)).toEqual({
      folder: "/Users/henly/Code/Marion Agent",
    });
  });

  it("accepts the parent name of a granted folder", () => {
    const life = { workspace: roots.workspace, granted: ["/Users/henly/Desktop/Marion Life/main"] };
    expect(resolveCoderFolder("Marion Life", life, lexicalPath)).toEqual({
      folder: "/Users/henly/Desktop/Marion Life/main",
    });
  });

  it.each([
    ["/Users/henly/Code/Other", "/Users/henly/Code/Other"],
    ["/Users/henly/Code/Marion Agent/../Other", "/Users/henly/Code/Other"],
    [
      "/Users/henly/Desktop/CLAUDE CODE/projects/hub/Marion Life/main",
      "/Users/henly/Desktop/CLAUDE CODE/projects/hub/Marion Life/main",
    ],
  ])("marks %s as a folder the owner has not given", (requested, ungranted) => {
    expect(resolveCoderFolder(requested, roots, lexicalPath)).toEqual({ ungranted });
  });

  it.each([
    ["Code/Marion Agent", "absolute path"],
    ["Downloads", "No folder named"],
    ["", "Name a folder"],
  ])("refuses %s", (requested, text) => {
    const resolved = resolveCoderFolder(requested, roots, lexicalPath);
    expect("error" in resolved && resolved.error).toContain(text);
  });

  it("expands ~ to the home folder", () => {
    const resolved = resolveCoderFolder(
      "~/Sites/blog",
      { workspace: "/w", granted: [`${homedir()}/Sites`] },
      lexicalPath,
    );
    expect(resolved).toEqual({ folder: `${homedir()}/Sites/blog` });
  });
});

describe("resolveCoderFolder on disk", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
  });
  const disk = () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "coder-relay-")));
    made.push(base);
    const workspace = join(base, "workspace");
    const outside = join(base, "outside");
    mkdirSync(join(workspace, "project"), { recursive: true });
    mkdirSync(outside);
    return { base, workspace, outside };
  };

  it("accepts a real folder inside the workspace", () => {
    const { workspace } = disk();
    expect(resolveCoderFolder(join(workspace, "project"), { workspace, granted: [] })).toEqual({
      folder: join(workspace, "project"),
    });
  });

  it("refuses a symlink in the workspace that leaves the allowed roots", () => {
    const { workspace, outside } = disk();
    symlinkSync(outside, join(workspace, "escape"));
    expect(resolveCoderFolder(join(workspace, "escape"), { workspace, granted: [] })).toEqual({ ungranted: outside });
  });

  it("resolves a granted symlink folder to its real path and refuses its parent", () => {
    const { base, workspace, outside } = disk();
    const linked = join(base, "Linked");
    symlinkSync(outside, linked);
    expect(resolveCoderFolder("Linked", { workspace, granted: [linked] })).toEqual({ folder: outside });
    expect(resolveCoderFolder(join(linked, ".."), { workspace, granted: [linked] })).toEqual({ ungranted: base });
  });

  it("gives the real path when a root is reached through a symlink", () => {
    const { base, workspace } = disk();
    const alias = join(base, "alias");
    symlinkSync(workspace, alias);
    expect(resolveCoderFolder(join(alias, "project"), { workspace: alias, granted: [] })).toEqual({
      folder: join(workspace, "project"),
    });
  });

  it("says that a missing folder outside the roots does not exist", () => {
    const { base, workspace } = disk();
    const resolved = resolveCoderFolder(join(base, "missing"), { workspace, granted: [] });
    expect("error" in resolved && resolved.error).toContain("does not exist");
  });

  it("says that a missing folder inside the roots does not exist", () => {
    const { workspace } = disk();
    const resolved = resolveCoderFolder(join(workspace, "missing"), { workspace, granted: [] });
    expect("error" in resolved && resolved.error).toContain("does not exist");
  });
});

describe("coderNeedsApproval", () => {
  const folder = "/Users/henly/Code/Marion Agent";

  it("asks the first time in a folder and not again", () => {
    expect(
      coderNeedsApproval({
        folder,
        approvedFolders: new Set(),
        fullAccess: false,
        alwaysAsk: false,
        ownerFullAccess: false,
      }),
    ).toBe(true);
    expect(
      coderNeedsApproval({
        folder,
        approvedFolders: new Set([folder]),
        fullAccess: false,
        alwaysAsk: false,
        ownerFullAccess: false,
      }),
    ).toBe(false);
  });

  it("does not ask an agent with full access", () => {
    expect(
      coderNeedsApproval({
        folder,
        approvedFolders: new Set(),
        fullAccess: true,
        alwaysAsk: false,
        ownerFullAccess: false,
      }),
    ).toBe(false);
  });

  it("always asks when the always-ask rules match, also with full access", () => {
    expect(
      coderNeedsApproval({
        folder,
        approvedFolders: new Set([folder]),
        fullAccess: true,
        alwaysAsk: true,
        ownerFullAccess: false,
      }),
    ).toBe(true);
  });
});

describe("coderNeedsApproval with the owner's Full access", () => {
  const folder = "/Users/henly/Code/Marion Agent";

  it("never asks, also for a new folder and the always-ask rules", () => {
    for (const alwaysAsk of [false, true])
      for (const fullAccess of [false, true])
        expect(
          coderNeedsApproval({ folder, approvedFolders: new Set(), fullAccess, alwaysAsk, ownerFullAccess: true }),
        ).toBe(false);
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

describe("coderFolderAccess", () => {
  const folder = "/Users/henly/Desktop/CLAUDE CODE/projects/hub/Marion Life/main";

  it("uses a folder that the owner has not given at once with Full access", () => {
    expect(coderFolderAccess({ ungranted: folder }, true)).toEqual({ folder, needsGrant: false });
  });

  it("asks the owner to give the folder without Full access", () => {
    expect(coderFolderAccess({ ungranted: folder }, false)).toEqual({ folder, needsGrant: true });
  });

  it("does not ask for a folder that the owner already gave", () => {
    expect(coderFolderAccess({ folder }, false)).toEqual({ folder, needsGrant: false });
  });

  it("keeps an error", () => {
    expect(coderFolderAccess({ error: "Name a folder." }, true)).toEqual({ error: "Name a folder." });
  });
});
