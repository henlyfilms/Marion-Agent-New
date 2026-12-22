import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setOwnerFullAccessSource } from "./owner-full-access";
import { checkAgentFolders, codexRuntimeRoots, codexSandboxConfig, codexSandboxPolicy } from "./workspace-sandbox";

describe.skipIf(process.platform === "win32")("the folders that Codex gets", () => {
  let base: string;
  const at = (...names: string[]) => join(base, ...names);
  const agent = () => ({
    id: "agent-links",
    provider: "codex" as const,
    access: "workspace" as const,
    roleMode: "builder" as const,
    additionalFolders: [at("link", "project")],
    workspacePath: at("link", "workspace"),
  });

  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "marion-codex-folders-")));
    for (const name of ["workspace", "shared", "project", "outside"]) mkdirSync(at("real", name), { recursive: true });
    symlinkSync(at("real"), at("link"));
    setOwnerFullAccessSource(() => false);
  });

  afterEach(() => {
    setOwnerFullAccessSource(() => false);
    rmSync(base, { recursive: true, force: true });
  });

  it("names each folder by its real path, because Codex refuses a link", async () => {
    await Effect.runPromise(checkAgentFolders(agent()));
    const shared = at("link", "shared");
    const areas = [shared, agent().workspacePath];
    const real = [at("real", "workspace"), at("real", "shared"), at("real", "project")];
    const policy = await Effect.runPromise(codexSandboxPolicy(agent(), shared, areas));
    expect(policy).toMatchObject({ type: "workspaceWrite" });
    if (policy.type !== "workspaceWrite") throw new Error("The bot has no sandbox.");
    expect([...policy.writableRoots].sort()).toEqual([...real].sort());
    const config = await Effect.runPromise(codexSandboxConfig(agent(), shared, areas));
    expect(config.sandbox_workspace_write?.writable_roots).toEqual(policy.writableRoots);
    expect(await Effect.runPromise(codexRuntimeRoots(agent(), shared, areas))).toEqual(policy.writableRoots);
  });

  it("leaves out a link that a bot can change", async () => {
    const planted = at("real", "shared", "planted");
    symlinkSync(at("real", "outside"), planted);
    const shared = at("real", "shared");
    const bot = { ...agent(), additionalFolders: [planted] };
    await Effect.runPromise(checkAgentFolders(bot));
    const roots = await Effect.runPromise(codexRuntimeRoots(bot, shared, [shared]));
    expect([...roots].sort()).toEqual([shared, at("real", "workspace")].sort());
  });

  it("keeps the given paths of a bot with full access", async () => {
    const bot = { ...agent(), access: "full" as const };
    const roots = await Effect.runPromise(codexRuntimeRoots(bot, at("link", "shared"), []));
    expect(roots).toContain(at("link", "workspace"));
  });
});
