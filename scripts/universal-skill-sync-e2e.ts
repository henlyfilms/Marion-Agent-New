import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect, Result } from "effect";
import { LocalSkillLibrary } from "../src/main/local-skill-library";
import { CORE_MANAGED_SKILL_SLUGS, coreManagedSkills, OWNERSHIP_MARKER } from "../src/main/managed-skill-service";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";
import { UniversalSkillSync } from "../src/main/universal-skill-sync";

const REPOSITORY = resolve(import.meta.dir, "..");
const WAIT_LIMIT_MS = 20_000;

const report: Array<{ name: string; passed: boolean; result?: Record<string, string>; error?: string }> = [];

function agentSummary(id: string, workspacePath: string): AgentSummary {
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

function skillMarkdown(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: A team rule.\n---\n\n${body}\n`;
}

async function failureMessage<A, E extends { cause: unknown }>(effect: Effect.Effect<A, E>): Promise<string | null> {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isSuccess(result)) return null;
  const cause = result.failure.cause;
  return cause instanceof Error ? cause.message : String(cause);
}

async function scenario(name: string, run: (root: string) => Promise<Record<string, string>>) {
  const root = await mkdtemp(join(tmpdir(), "marion-universal-sync-"));
  try {
    report.push({ name, passed: true, result: await run(root) });
  } catch (error) {
    report.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function makeTeam(root: string) {
  const agents = await Promise.all(
    ["agent-a", "agent-b"].map(async (id) => {
      const workspace = join(root, id);
      await mkdir(join(workspace, "source"), { recursive: true });
      return agentSummary(id, workspace);
    }),
  );
  const list = () => agents;
  const library = new LocalSkillLibrary(join(root, "library"), list);
  const service = new SkillMarketplaceService(list, () => Effect.void, library);
  return { agents, library, service };
}

async function states(service: SkillMarketplaceService, agentIds: readonly string[], skillId: string) {
  const found: string[] = [];
  for (const agentId of agentIds) {
    const listed = await Effect.runPromise(service.listInstalled(agentId));
    const skill = listed.find((entry) => entry.skillId === skillId);
    found.push(skill ? `${skill.state}@${skill.installedVersion}` : "missing");
  }
  return found.join(",");
}

async function waitForStates(
  service: SkillMarketplaceService,
  agentIds: readonly string[],
  skillId: string,
  expected: string,
): Promise<string> {
  const deadline = Date.now() + WAIT_LIMIT_MS;
  let current = await states(service, agentIds, skillId);
  while (current !== expected) {
    if (Date.now() > deadline) throw new Error(`Expected ${expected}, found ${current}.`);
    await new Promise((settle) => setImmediate(settle));
    current = await states(service, agentIds, skillId);
  }
  return current;
}

await scenario("A universal skill installs, upgrades, and keeps an owner edit", async (root) => {
  const { agents, library, service } = await makeTeam(root);
  const [first, second] = agents;
  assert.ok(first && second);
  const ids = agents.map((agent) => agent.id);
  await writeFile(join(first.workspacePath, "source/SKILL.md"), skillMarkdown("Team rule", "Revision 1."));
  const created = await Effect.runPromise(library.create(first.id, "source"));
  const sync = new UniversalSkillSync({ skills: service, agentIds: () => ids, universalSkillIds: () => [created.id] });

  sync.request();
  const installed = await waitForStates(service, ids, created.id, "installed@1,installed@1");

  await writeFile(join(first.workspacePath, "source/SKILL.md"), skillMarkdown("Team rule", "Revision 2."));
  await Effect.runPromise(library.revise(first.id, created.id, 1, "source"));
  sync.request();
  const upgraded = await waitForStates(service, ids, created.id, "installed@2,installed@2");

  const editedFile = join(second.workspacePath, ".claude/skills", created.slug, "SKILL.md");
  const ownerText = skillMarkdown("Team rule", "The owner changed this copy.");
  await writeFile(editedFile, ownerText);
  await writeFile(join(first.workspacePath, "source/SKILL.md"), skillMarkdown("Team rule", "Revision 3."));
  await Effect.runPromise(library.revise(first.id, created.id, 2, "source"));
  sync.request();
  const kept = await waitForStates(service, ids, created.id, "installed@3,modified@2");
  assert.equal(await readFile(editedFile, "utf8"), ownerText);
  return { installed, upgraded, kept };
});

await scenario(
  "B core managed skills install for every agent and upgrade when the app ships a new text",
  async (root) => {
    const { agents } = await makeTeam(root);
    const resources = join(root, "resources");
    await cp(join(REPOSITORY, "resources/managed-skills"), join(resources, "managed-skills"), { recursive: true });
    const [first, second] = agents;
    assert.ok(first && second);
    const foreign = join(second.workspacePath, ".agents/skills/do-not-sabotage");
    await mkdir(foreign, { recursive: true });
    await writeFile(join(foreign, "SKILL.md"), "The owner's own folder.\n");

    await Effect.runPromise(Effect.all(coreManagedSkills(resources).map((skill) => skill.syncAll(agents))));
    const result: Record<string, string> = {};
    for (const slug of CORE_MANAGED_SKILL_SLUGS) {
      const shipped = await readFile(join(resources, "managed-skills", slug, "SKILL.md"), "utf8");
      const target = join(first.workspacePath, ".claude/skills", slug);
      assert.equal(await readFile(join(target, "SKILL.md"), "utf8"), shipped);
      assert.match(await readFile(join(target, OWNERSHIP_MARKER), "utf8"), new RegExp(`"slug":"${slug}"`, "u"));
      result[slug] = "installed";
    }
    assert.equal(await readFile(join(foreign, "SKILL.md"), "utf8"), "The owner's own folder.\n");
    result.foreignFolder = "kept";

    const guide = join(resources, "managed-skills/marion-agent-guide/SKILL.md");
    const newer = `${await readFile(guide, "utf8")}\n- A newer revision.\n`;
    await writeFile(guide, newer);
    await Effect.runPromise(Effect.all(coreManagedSkills(resources).map((skill) => skill.syncAll(agents))));
    for (const agent of agents)
      for (const folder of [".agents/skills", ".claude/skills"])
        assert.equal(await readFile(join(agent.workspacePath, folder, "marion-agent-guide/SKILL.md"), "utf8"), newer);
    result.upgrade = "every copy has the new text";
    return result;
  },
);

await scenario("C the local library refuses a skill with a managed slug", async (root) => {
  const { agents, library } = await makeTeam(root);
  const [first] = agents;
  assert.ok(first);
  const result: Record<string, string> = {};
  for (const slug of CORE_MANAGED_SKILL_SLUGS) {
    await writeFile(join(first.workspacePath, "source/SKILL.md"), skillMarkdown(slug, "A copy."));
    const message: string | null = await failureMessage(library.create(first.id, "source"));
    assert.ok(message !== null, `The library accepted ${slug}.`);
    assert.equal(message, sourceText("error.skill.managedSlug", { slug }));
    result[slug] = message;
  }
  return result;
});

await mkdir(".marion-build", { recursive: true });
await writeFile(".marion-build/universal-skill-sync-e2e.json", `${JSON.stringify(report, null, 2)}\n`);
for (const entry of report)
  process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}\n`);
if (report.some((entry) => !entry.passed)) process.exitCode = 1;
