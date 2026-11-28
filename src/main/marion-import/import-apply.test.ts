import { readFileSync } from "node:fs";
import {
  type CreateRoutineInput,
  MARION_IMPORT_NORMALIZATIONS,
  type MarionImportNormalizationId,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseMarionBotsExport } from "./bots-export-parser";
import {
  agentUpdateInput,
  applyMarionImport,
  MarionImportStepFailed,
  type MarionImportTargets,
  skillMarkdown,
} from "./import-apply";
import type { MarionLedger } from "./import-ledger";
import { type MarionLedgerEntry, planMarionImport } from "./import-plan";

const fixture = readFileSync(new URL("./test-fixtures/synthetic-bots-export.md", import.meta.url), "utf8");
const exported = parseMarionBotsExport(fixture);

class FakeLedger implements MarionLedger {
  readonly saved: Record<string, MarionLedgerEntry> = {};
  entries() {
    return structuredClone(this.saved);
  }
  record(key: string, entry: MarionLedgerEntry) {
    return Effect.sync(() => {
      this.saved[key] = entry;
    });
  }
}

class FakeTargets implements MarionImportTargets {
  readonly calls: string[] = [];
  readonly agents = new Map<string, UpdateAgentInput & { instructions?: string }>();
  readonly memories = new Map<string, { agentId: string; text: string }>();
  readonly skills = new Map<string, string>();
  readonly installed = new Set<string>();
  readonly universalSkills = new Set<string>();
  readonly universalMemories = new Map<string, { text: string; locked: boolean }>();
  readonly routines = new Map<string, CreateRoutineInput>();
  readonly pins = new Set<string>();
  defaults: unknown = null;
  failOn: string | null = null;
  #next = 0;

  #id(prefix: string): string {
    this.#next += 1;
    return `${prefix}-${this.#next}`;
  }

  #call<A>(name: string, work: () => A) {
    return Effect.suspend(() => {
      this.calls.push(name);
      if (this.failOn === name) {
        this.failOn = null;
        return Effect.fail(new MarionImportStepFailed({ step: name, cause: new Error("The store refused.") }));
      }
      return Effect.succeed(work());
    });
  }

  setModelDefaults(change: unknown) {
    return this.#call("setModelDefaults", () => {
      this.defaults = change;
    });
  }
  addUniversalMemory(text: string) {
    return this.#call("addUniversalMemory", () => {
      const id = this.#id("umem");
      this.universalMemories.set(id, { text, locked: false });
      return id;
    });
  }
  changeUniversalMemory(memoryId: string, change: { text?: string; locked: boolean }) {
    return this.#call("changeUniversalMemory", () => {
      const current = this.universalMemories.get(memoryId);
      if (current) this.universalMemories.set(memoryId, { text: change.text ?? current.text, locked: change.locked });
    });
  }
  publishSkill(input: { skillId: string | null; markdown: string }) {
    return this.#call("publishSkill", () => {
      const id = input.skillId ?? this.#id("skill");
      this.skills.set(id, input.markdown);
      return id;
    });
  }
  installSkill(agentId: string, skillId: string) {
    return this.#call("installSkill", () => {
      this.installed.add(`${agentId}:${skillId}`);
    });
  }
  markUniversalSkill(skillId: string) {
    return this.#call("markUniversalSkill", () => {
      this.universalSkills.add(skillId);
    });
  }
  createAgent(input: { name: string; title: string; description: string }) {
    return this.#call("createAgent", () => {
      const id = this.#id("agent");
      this.agents.set(id, { agentId: id, ...input });
      return id;
    });
  }
  updateAgent(input: UpdateAgentInput) {
    return this.#call("updateAgent", () => {
      this.agents.set(input.agentId, { ...this.agents.get(input.agentId), ...input });
    });
  }
  saveInstructions(agentId: string, text: string) {
    return this.#call("saveInstructions", () => {
      const agent = this.agents.get(agentId);
      if (agent) agent.instructions = text;
    });
  }
  pinAgent(agentId: string) {
    return this.#call("pinAgent", () => {
      this.pins.add(agentId);
    });
  }
  createMemory(agentId: string, text: string) {
    return this.#call("createMemory", () => {
      const id = this.#id("memory");
      this.memories.set(id, { agentId, text });
      return id;
    });
  }
  updateMemory(agentId: string, memoryId: string, text: string) {
    return this.#call("updateMemory", () => {
      this.memories.set(memoryId, { agentId, text });
    });
  }
  createRoutine(input: CreateRoutineInput) {
    return this.#call("createRoutine", () => {
      const id = this.#id("routine");
      this.routines.set(id, input);
      return id;
    });
  }
  updateRoutine(input: { routineId: string; active?: boolean }) {
    return this.#call("updateRoutine", () => {
      const current = this.routines.get(input.routineId);
      if (current && input.active !== undefined)
        this.routines.set(input.routineId, { ...current, active: input.active });
    });
  }

  localIds(): Set<string> {
    return new Set([
      ...this.agents.keys(),
      ...this.memories.keys(),
      ...this.skills.keys(),
      ...this.routines.keys(),
      ...this.universalMemories.keys(),
      "model-defaults",
    ]);
  }
}

function runImport(
  targets: FakeTargets,
  ledger: FakeLedger,
  normalizations: ReadonlySet<MarionImportNormalizationId> = new Set(MARION_IMPORT_NORMALIZATIONS),
) {
  const plan = planMarionImport(exported, {
    ledger: ledger.entries(),
    localIds: targets.localIds(),
    normalizations,
    timezone: "Europe/Paris",
  });
  return Effect.runPromise(applyMarionImport(plan, targets, ledger, () => "2030-01-05T00:00:00.000Z"));
}

describe("applyMarionImport", () => {
  it("imports everything once and changes nothing on the second run", async () => {
    const targets = new FakeTargets();
    const ledger = new FakeLedger();
    const first = await runImport(targets, ledger);
    expect(first).toEqual({
      status: "done",
      counts: { create: 16, update: 0, skip: 0 },
      failure: null,
      failedStep: null,
    });
    expect(targets.agents.size).toBe(2);
    expect(targets.memories.size).toBe(5);
    expect(targets.skills.size).toBe(4);
    expect(targets.installed.size).toBe(3);
    expect(targets.routines.size).toBe(3);
    expect([...targets.universalMemories.values()]).toEqual([
      { text: "Sample rule: always start the sample tool in sample mode.", locked: true },
    ]);
    expect(targets.universalSkills.size).toBe(1);
    expect(targets.pins.size).toBe(1);
    expect([...targets.agents.values()].map((agent) => agent.name)).toEqual(["Pip", "Quokka"]);
    expect(Object.keys(ledger.saved)).toHaveLength(16);
    expect(Object.values(ledger.saved).every((entry) => entry.hash.length === 64)).toBe(true);

    const callsBefore = targets.calls.length;
    const second = await runImport(targets, ledger);
    expect(second.counts).toEqual({ create: 0, update: 0, skip: 16 });
    expect(targets.calls.length).toBe(callsBefore);
    expect(targets.agents.size).toBe(2);
    expect(targets.memories.size).toBe(5);
  });

  it("updates in place when the owner changes a proposal", async () => {
    const targets = new FakeTargets();
    const ledger = new FakeLedger();
    await runImport(targets, ledger);
    const changed = await runImport(targets, ledger, new Set(["short-names", "label-from-name"]));
    expect(changed.counts).toEqual({ create: 0, update: 3, skip: 13 });
    expect(targets.agents.size).toBe(2);
    expect(targets.routines.size).toBe(3);
    expect([...targets.agents.values()][0]).toMatchObject({ reasoningEffort: "high", followsDefaultEffort: false });
  });

  it("stops at the first failure and finishes safely on the next run", async () => {
    const targets = new FakeTargets();
    const ledger = new FakeLedger();
    targets.failOn = "installSkill";
    const stopped = await runImport(targets, ledger);
    expect(stopped.status).toBe("stopped");
    expect(stopped.failure).toBe("installSkill: The store refused.");
    expect(targets.agents.size).toBe(1);

    const retried = await runImport(targets, ledger);
    expect(retried.status).toBe("done");
    expect(targets.agents.size).toBe(2);
    expect(targets.memories.size).toBe(5);
    expect(targets.skills.size).toBe(4);
    expect(targets.installed.size).toBe(3);

    const third = await runImport(targets, ledger);
    expect(third.counts).toEqual({ create: 0, update: 0, skip: 16 });
  });

  it("does not make a second agent when the profile update fails after the create", async () => {
    const targets = new FakeTargets();
    const ledger = new FakeLedger();
    targets.failOn = "updateAgent";
    expect((await runImport(targets, ledger)).status).toBe("stopped");
    expect(targets.agents.size).toBe(1);
    expect((await runImport(targets, ledger)).status).toBe("done");
    expect(targets.agents.size).toBe(2);
    expect([...targets.agents.values()][0]?.name).toBe("Pip");
  });
});

describe("skillMarkdown", () => {
  it("writes valid front matter and keeps the body", () => {
    const text = skillMarkdown({
      name: "Lessons: learned",
      description: "Line one\nline two",
      body: "```sql\nSELECT 1;\n```",
    });
    const [, frontmatter = "", body = ""] = /^---\n([\s\S]*?)\n---\n\n([\s\S]*)$/u.exec(text) ?? [];
    expect(parse(frontmatter)).toEqual({ name: "Lessons: learned", description: "Line one\nline two" });
    expect(body).toBe("```sql\nSELECT 1;\n```\n");
  });
});

describe("agentUpdateInput", () => {
  it("follows the defaults when the export has no provider", () => {
    const input = agentUpdateInput("agent-1", {
      name: "A",
      title: "",
      description: "",
      instructions: "",
      avatarColor: null,
      avatarShape: "marionberry",
      avatarGlow: true,
      avatarStemColor: null,
      executive: false,
      pinned: false,
      runtime: { provider: null, model: null, effort: null },
    });
    expect(input).toMatchObject({ followsDefaultModel: true, followsDefaultEffort: true });
    expect(input).not.toHaveProperty("provider");
    expect(input).not.toHaveProperty("executive");
  });
});
