import type { MarketplaceSkillDetail, SkillConversationEvent } from "@marion/contracts/ipc";
import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { skillInstructions } from "./developer-instructions";
import { memoryReviewPrompt, SkillReviewResult } from "./memory-review-prompt";
import {
  LOCAL_SKILL_TOOL_DEFINITIONS,
  type LocalSkillTools,
  type PatchLocalSkillInput,
  patchSkillText,
  type RestoreLocalSkillInput,
  runLocalSkillTool,
} from "./skill-tools";

const SKILL_ID = "local-skill-00000000-0000-4000-8000-000000000001";
const TEXT =
  "---\nname: report-format\n---\n1. Collect the numbers.\n2. Write a long summary.\n3. Write a long summary.\n";

describe("patchSkillText", () => {
  it("replaces one exact match", () => {
    expect(
      patchSkillText(TEXT, { find: "1. Collect the numbers.", replace: "1. Collect the numbers from the CSV." }),
    ).toEqual({
      ok: true,
      text: TEXT.replace("1. Collect the numbers.", "1. Collect the numbers from the CSV."),
      replacements: 1,
    });
  });

  it("rejects a missing target", () => {
    expect(patchSkillText(TEXT, { find: "4. Send it.", replace: "x" })).toMatchObject({
      ok: false,
      reason: "not-found",
    });
  });

  it("rejects an ambiguous target unless replaceAll is set", () => {
    expect(patchSkillText(TEXT, { find: "Write a long summary.", replace: "Write three bullets." })).toMatchObject({
      ok: false,
      reason: "ambiguous",
      message: expect.stringMatching(/matches 2 times/u),
    });
    const all = patchSkillText(TEXT, {
      find: "Write a long summary.",
      replace: "Write three bullets.",
      replaceAll: true,
    });
    expect(all).toMatchObject({ ok: true, replacements: 2 });
    expect(all.ok && all.text.includes("long summary")).toBe(false);
  });

  it("rejects a patch that changes nothing and keeps replacement text literal", () => {
    expect(patchSkillText(TEXT, { find: "Collect", replace: "Collect" })).toMatchObject({ reason: "unchanged" });
    const literal = patchSkillText(TEXT, { find: "1. Collect", replace: "1. Collect $& $1" });
    expect(literal.ok && literal.text.includes("1. Collect $& $1 the numbers.")).toBe(true);
  });
});

function detail(version: number): MarketplaceSkillDetail {
  return {
    id: SKILL_ID,
    slug: "report-format",
    name: "Report format",
    description: "Write the weekly report.",
    category: "other",
    creatorName: "",
    version,
    installs: 0,
    featured: false,
    iconUrl: null,
    updatedAt: "2026-12-03T00:00:00.000Z",
    versionId: `v${version}`,
    bundleSha256: "0".repeat(64),
    files: ["SKILL.md"],
    instructions: TEXT,
  };
}

function fakeTools() {
  const patches: PatchLocalSkillInput[] = [];
  const restores: RestoreLocalSkillInput[] = [];
  const unused = () => Effect.die(new Error("Not used by this check."));
  const tools: LocalSkillTools = {
    create: unused,
    revise: unused,
    patch: (input) =>
      Effect.sync(() => {
        patches.push(input);
        return detail(input.expectedRevision + 1);
      }),
    restore: (input) =>
      Effect.sync(() => {
        restores.push(input);
        return detail(input.expectedRevision + 1);
      }),
    list: unused,
    get: unused,
    install: unused,
    listInstalled: unused,
    setEnabled: unused,
    uninstall: unused,
  };
  return { tools, patches, restores };
}

describe("patch_skill and restore_skill_revision tools", () => {
  it("are registered with the local skill tools", () => {
    const names = LOCAL_SKILL_TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names).toEqual(expect.arrayContaining(["patch_skill", "restore_skill_revision"]));
  });

  it("patches for the calling agent, bumps the revision and reports the change", async () => {
    const { tools, patches } = fakeTools();
    const events: SkillConversationEvent[] = [];
    const args = { skillId: SKILL_ID, expectedRevision: 2, find: "long summary", replace: "three bullets" };
    const result = await Effect.runPromise(
      runLocalSkillTool(
        tools,
        "agent-1",
        "patch_skill",
        args,
        (id) => id ?? "agent-1",
        (event) => events.push(event),
      ),
    );
    expect(patches).toEqual([{ agentId: "agent-1", ...args }]);
    expect(result).toMatchObject({ id: SKILL_ID, version: 3, previousRevision: 2 });
    expect(events).toEqual([{ action: "revised", skillId: SKILL_ID, revision: 3, skillName: "Report format" }]);
  });

  it("restores an earlier revision as the next revision", async () => {
    const { tools, restores } = fakeTools();
    const args = { skillId: SKILL_ID, expectedRevision: 3, revision: 1 };
    const result = await Effect.runPromise(
      runLocalSkillTool(tools, "agent-1", "restore_skill_revision", args, (id) => id ?? "agent-1"),
    );
    expect(restores).toEqual([{ agentId: "agent-1", ...args }]);
    expect(result).toMatchObject({ version: 4, restoredRevision: 1 });
  });

  it("rejects a patch without an exact find text or with an unknown skill id", async () => {
    const { tools, patches } = fakeTools();
    const run = (args: unknown) =>
      Effect.runPromiseExit(runLocalSkillTool(tools, "agent-1", "patch_skill", args, (id) => id ?? "agent-1"));
    expect(Exit.isFailure(await run({ skillId: SKILL_ID, expectedRevision: 1, find: "", replace: "x" }))).toBe(true);
    expect(Exit.isFailure(await run({ skillId: "home:x", expectedRevision: 1, find: "a", replace: "b" }))).toBe(true);
    expect(patches).toEqual([]);
  });
});

describe("autonomous skill creation", () => {
  it("lets an agent with automatic skill learning save a recurring workflow on its own, generic and private", () => {
    const text = skillInstructions(true);
    expect(text).toMatch(/recurring, high-value workflow or design standard/u);
    expect(text).toMatch(/on your own with marion\.create_skill/u);
    expect(text).toMatch(/no names, dates, quotes, secrets, personal data/u);
    expect(text).toMatch(/marion\.patch_skill/u);
    expect(text).toMatch(/marion\.restore_skill_revision/u);
  });

  it("changes a skill only on request, and offers none, when skill learning is off", () => {
    const text = skillInstructions(false);
    expect(text).toMatch(/only when the user asks for it/u);
    expect(text).toMatch(/do not offer to save one/u);
    expect(text).not.toMatch(/on your own/u);
  });

  it("accepts a recurring workflow as a learning signal in the background review", () => {
    const decode = Schema.decodeUnknownSync(SkillReviewResult);
    expect(
      decode({ skill: { action: "create", signal: "workflow", name: "Weekly report", message: "Use three bullets." } }),
    ).toMatchObject({ skill: { action: "create", name: "Weekly report" } });
    const prompt = memoryReviewPrompt(
      { name: "Reporter", title: "", description: "" },
      { epoch: 0, limit: 10, essentialBytes: 0, memories: [] },
      [],
      { skills: [], earlierSkillLines: [], canCreate: true },
    );
    expect(prompt).toMatch(/"workflow" when the agent did a multi-step workflow/u);
    expect(prompt).toMatch(/also when nobody asked to save it/u);
  });
});
