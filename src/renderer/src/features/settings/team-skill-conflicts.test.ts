import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_FAILOVER_POLICIES, AGENT_ROLE_MODES } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import {
  detectTeamConflicts,
  estimateTeamTextTokens,
  type TeamConflictBot,
  type TeamConflictItem,
  universalMemoryTokens,
  universalSkillFootprint,
} from "./team-skill-conflicts";

const root = join(__dirname, "../../../../..");
const fixture = (name: string) => readFileSync(join(root, "scripts/fixtures/universal-team", name), "utf8");
const managed = (slug: string) => readFileSync(join(root, "resources/managed-skills", slug, "SKILL.md"), "utf8");

const skill = (id: string, text: string): TeamConflictItem => ({ id, kind: "skill", name: id, text });
const memory = (id: string, text: string): TeamConflictItem => ({ id, kind: "memory", name: id, text });

const liveBot: TeamConflictBot = { id: "taylor" };

function rules(items: readonly TeamConflictItem[], bots: readonly TeamConflictBot[], fullAccess: boolean) {
  return detectTeamConflicts({ items, bots, fullAccess }).map((conflict) => `${conflict.itemId}:${conflict.rule}`);
}

describe("detectTeamConflicts", () => {
  it("flags each live text that sabotaged runs, with the live settings", () => {
    const found = rules(
      [
        skill("token-optimizer", fixture("token-optimizer.md")),
        skill("old-guide", fixture("old-marion-agent-guide.md")),
        skill("permission-mode", fixture("claude-permission-mode.md")),
        memory("umem-648143ae", fixture("auto-mode-memory.txt")),
        skill("builder-token-optimizer", fixture("builder-token-optimizer.md")),
      ],
      [liveBot],
      true,
    );
    expect(found).toEqual(
      expect.arrayContaining([
        "token-optimizer:forcesDelegation",
        "token-optimizer:switchesProvider",
        "token-optimizer:rotatesChat",
        "token-optimizer:fixedModel",
        "old-guide:forcesDelegation",
        "old-guide:fixedModel",
        "old-guide:permissionMode",
        "permission-mode:permissionMode",
        "permission-mode:fixedModel",
        "umem-648143ae:permissionMode",
        "builder-token-optimizer:limitsVerification",
      ]),
    );
  });

  it("shows the sentence that matched", () => {
    const [conflict] = detectTeamConflicts({
      items: [memory("umem-648143ae", fixture("auto-mode-memory.txt"))],
      bots: [liveBot],
      fullAccess: true,
    });
    expect(conflict).toMatchObject({
      rule: "permissionMode",
      setting: "fullAccess",
      agentIds: ["taylor"],
      sentences: [
        "Claude Code is always launched in auto mode (never don't ask mode unless explicitly instructed by the user).",
      ],
    });
  });

  it("never flags the managed skills or an unrelated skill, for any setting", () => {
    const items = [
      skill("do-not-sabotage", managed("do-not-sabotage")),
      skill("marion-agent-guide", managed("marion-agent-guide")),
      skill("prompt-engineering", fixture("prompt-engineering.md")),
    ];
    const bots = AGENT_ROLE_MODES.flatMap((roleMode) =>
      AGENT_FAILOVER_POLICIES.map((failoverPolicy) => ({
        id: `${roleMode}-${failoverPolicy}`,
        roleMode,
        failoverPolicy,
      })),
    );
    expect(rules(items, bots, true)).toEqual([]);
    expect(rules(items, bots, false)).toEqual([]);
  });

  it("compares role texts with the role of each bot", () => {
    const items = [skill("token-optimizer", fixture("token-optimizer.md")), skill("direct", "You are a Builder.")];
    const conflicts = detectTeamConflicts({
      items,
      bots: [
        { id: "reporter", roleMode: "reporter" },
        { id: "builder", roleMode: "builder" },
        { id: "both", roleMode: "builder_reporter" },
      ],
      fullAccess: false,
    });
    expect(conflicts.find((conflict) => conflict.rule === "forcesDelegation")?.agentIds).toEqual(["builder", "both"]);
    expect(conflicts.find((conflict) => conflict.rule === "forcesDirectEdits")?.agentIds).toEqual(["reporter"]);
    expect(rules(items, [{ id: "reporter", roleMode: "reporter" }], false)).not.toContain(
      "token-optimizer:forcesDelegation",
    );
  });

  it("compares permission texts with Full access", () => {
    const items = [
      memory("auto", fixture("auto-mode-memory.txt")),
      memory("bypass", "Run Claude Code with bypassPermissions."),
      memory("guard", "Never use bypassPermissions."),
    ];
    expect(rules(items, [liveBot], false)).toEqual(["bypass:skipsApprovals"]);
    expect(rules(items, [liveBot], true)).toEqual(["auto:permissionMode"]);
  });

  it("flags a hold rule only for a bot whose failover policy is backup", () => {
    const items = [skill("permission-mode", fixture("claude-permission-mode.md"))];
    const holds = (failoverPolicy: TeamConflictBot["failoverPolicy"]) =>
      rules(items, [{ id: "bot", failoverPolicy }], false).includes("permission-mode:holdsProvider");
    expect(holds("backup")).toBe(true);
    expect(holds("hold")).toBe(false);
    expect(holds("inherit")).toBe(false);
    expect(holds(undefined)).toBe(false);
  });

  it("finds nothing when there is no bot for a bot setting", () => {
    expect(rules([skill("token-optimizer", fixture("token-optimizer.md"))], [], false)).toEqual([]);
  });
});

describe("token footprint", () => {
  it("counts the prompt line of a memory", () => {
    expect(universalMemoryTokens("abcd")).toBe(estimateTeamTextTokens("- abcd\n"));
    expect(estimateTeamTextTokens("abcdefgh")).toBe(2);
  });

  it("counts only the name and description in each turn", () => {
    const footprint = universalSkillFootprint({ name: "Tool", description: "Does it.", instructions: "x".repeat(400) });
    expect(footprint).toEqual({ eachTurn: 4, whenUsed: 100 });
  });
});
