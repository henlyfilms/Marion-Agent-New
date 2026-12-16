import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary, InstalledSkill } from "@marion/contracts/ipc";
import { redactText, registerSecretValue } from "@marion/logging";
import { Cause, Effect, Exit } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { runLocalSkillTool } from "../backend/agent/skill-tools";
import { LocalSkillLibrary } from "./local-skill-library";
import { keepSkillIdsReadable, localSkillTools } from "./local-skill-tools";
import { SkillMarketplaceService } from "./skill-marketplace-service";

const SAVED_PASSWORD = "marion";
const CURATED_ID = "marion-curated-skill-daily-brief";
const GITHUB_ID = `github:marion/skills@${"a".repeat(40)}:skills/marion-notes`;
const WORKSPACE_ID = "home:marion-notes";

function installed(skillId: string, origin: NonNullable<InstalledSkill["origin"]>): InstalledSkill {
  return {
    skillId,
    slug: skillId,
    name: skillId,
    installedVersion: 1,
    availableVersion: 1,
    state: "installed",
    enabled: true,
    origin,
  };
}

describe("installed skill ids and a short saved password", () => {
  it("keeps the ids of installed skills readable and masks the password everywhere else", async () => {
    registerSecretValue(SAVED_PASSWORD, { allowShort: true });
    const ids = JSON.stringify([CURATED_ID, GITHUB_ID, WORKSPACE_ID]);
    expect(JSON.parse(redactText(ids))).toEqual(["[redacted]", "github:[redacted]:[redacted]", "home:[redacted]"]);

    await Effect.runPromise(
      keepSkillIdsReadable([
        installed(CURATED_ID, "marketplace"),
        installed(GITHUB_ID, "marketplace"),
        installed(WORKSPACE_ID, "workspace"),
      ]),
    );

    expect(JSON.parse(redactText(ids))).toEqual([CURATED_ID, GITHUB_ID, "home:[redacted]"]);
    expect(redactText(`pw=${SAVED_PASSWORD}; ${SAVED_PASSWORD}-other-word "${SAVED_PASSWORD}"`)).toBe(
      'pw=[redacted]; [redacted] "[redacted]"',
    );
  });
});

const SLUG = "report-format";
const skillText = (body: string) =>
  `---\nname: ${SLUG}\ndescription: Write the weekly report in the user's format.\n---\n${body}\n`;
const V1 = skillText("1. Collect the numbers.\n2. Write a long summary.");
const bases: string[] = [];

afterEach(async () => {
  await Promise.all(bases.splice(0).map((base) => rm(base, { recursive: true, force: true })));
});

function agent(id: string, workspacePath: string): AgentSummary {
  return {
    id,
    name: id,
    title: "",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "medium",
    threadId: null,
    workspacePath,
    preview: "",
    updatedAt: null,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

async function skillLibrary() {
  const base = await mkdtemp(join(tmpdir(), "marion-skill-patch-"));
  bases.push(base);
  const workspace = join(base, "caller");
  await mkdir(join(workspace, "drafts", SLUG), { recursive: true });
  await writeFile(join(workspace, "drafts", SLUG, "SKILL.md"), V1);
  const agents = [agent("caller", workspace)];
  const revised: string[] = [];
  const library = new LocalSkillLibrary(
    join(base, "library"),
    () => agents,
    (skillId) => revised.push(skillId),
  );
  const tools = localSkillTools(
    new SkillMarketplaceService(
      () => agents,
      () => Effect.void,
      library,
    ),
  );
  const run = (tool: string, args: unknown) =>
    Effect.runPromiseExit(runLocalSkillTool(tools, "caller", tool, args, (target) => target ?? "caller"));
  const created = await run("create_skill", { sourcePath: `drafts/${SLUG}` });
  if (!Exit.isSuccess(created)) throw new Error("The skill was not created.");
  const [skill] = await Effect.runPromise(library.list());
  if (!skill) throw new Error("The library has no skill.");
  const { id } = skill;
  const installedText = () => readFile(join(workspace, ".agents", "skills", SLUG, "SKILL.md"), "utf8");
  return { library, run, id, installedText, revised };
}

const failure = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) ? Cause.pretty(exit.cause) : "The tool did not fail.";

describe("patch_skill on the local skill library", () => {
  it("patches SKILL.md in place, bumps the revision and installs it for the caller", async () => {
    const { library, run, id, installedText, revised } = await skillLibrary();
    expect(revised).toEqual([]);
    const patched = await run("patch_skill", {
      skillId: id,
      expectedRevision: 1,
      find: "2. Write a long summary.",
      replace: "2. Write three bullets, no summary.",
    });
    expect(Exit.isSuccess(patched) && patched.value).toMatchObject({ version: 2, previousRevision: 1 });
    expect(revised).toEqual([id]);
    expect((await Effect.runPromise(library.get(id))).instructions).toContain("2. Write three bullets, no summary.");
    expect((await Effect.runPromise(library.get(id, 1))).instructions).toContain("2. Write a long summary.");
    expect(await installedText()).toContain("2. Write three bullets, no summary.");
  });

  it("rejects a missing or ambiguous target, a stale revision and a name change without a new revision", async () => {
    const { library, run, id } = await skillLibrary();
    const patch = (args: { find: string; replace: string }) =>
      run("patch_skill", { skillId: id, expectedRevision: 1, ...args });
    expect(failure(await patch({ find: "3. Send it.", replace: "x" }))).toMatch(/not in SKILL\.md/u);
    expect(failure(await patch({ find: ". ", replace: "; " }))).toMatch(/matches 2 times/u);
    expect(failure(await patch({ find: `name: ${SLUG}`, replace: "name: other-name" }))).not.toBe(
      "The tool did not fail.",
    );
    expect(
      failure(await run("patch_skill", { skillId: id, expectedRevision: 2, find: "1.", replace: "One." })),
    ).toMatch(/Read its latest revision/u);
    expect(await Effect.runPromise(library.revisions(id))).toEqual([1]);
  });

  it("rolls back to an earlier revision as the next revision and keeps the history", async () => {
    const { library, run, id, installedText } = await skillLibrary();
    await run("patch_skill", { skillId: id, expectedRevision: 1, find: "long summary", replace: "short summary" });
    const restored = await run("restore_skill_revision", { skillId: id, expectedRevision: 2, revision: 1 });
    expect(Exit.isSuccess(restored) && restored.value).toMatchObject({ version: 3, restoredRevision: 1 });
    expect((await Effect.runPromise(library.get(id))).instructions).toContain("2. Write a long summary.");
    expect(await Effect.runPromise(library.revisions(id))).toEqual([1, 2, 3]);
    expect(await installedText()).toContain("2. Write a long summary.");
    expect(failure(await run("restore_skill_revision", { skillId: id, expectedRevision: 3, revision: 3 }))).toMatch(
      /earlier revision than 3/u,
    );
  });
});
