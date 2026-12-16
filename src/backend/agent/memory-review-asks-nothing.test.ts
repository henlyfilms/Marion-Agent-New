import { EventEmitter } from "node:events";
import type { AgentModelOption, AgentSummary, ConversationMessage, SkillLearningMode } from "@marion/contracts/ipc";
import { Effect, Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentClient } from "../agent-client";
import { skillInstructions } from "./developer-instructions";
import { MemoryReview } from "./memory-review";
import { learningReviewRules, memoryReviewPrompt } from "./memory-review-prompt";
import { ProfileClients } from "./profile-clients";
import type { LearnedSkillDraft, SkillLearner } from "./skill-learning";

const answers = vi.hoisted((): { review: string; writer: string; prompts: string[] } => ({
  review: "",
  writer: "",
  prompts: [],
}));

vi.mock("./profile-generation", async (original) => ({
  ...(await original<typeof import("./profile-generation")>()),
  generateTextWithoutTools: (_client: unknown, _model: unknown, prompt: string) =>
    Effect.sync(() => {
      answers.prompts.push(prompt);
      return prompt.includes("<chat>") && prompt.includes("<memories>") ? answers.review : answers.writer;
    }),
}));

class SaveFailed extends Schema.TaggedError<SaveFailed>()("SaveFailed", {}) {}

class IdleClient extends EventEmitter implements AgentClient {
  readonly provider = "codex" as const;
  readonly running = false;
  start() {}
  stop() {
    return Effect.void;
  }
  request() {
    return Effect.die(new Error("The test makes no request."));
  }
  notify() {}
  respond() {}
  respondError() {}
}

const SKILL_ID = "local-skill-00000000-0000-4000-8000-000000000001";
const MODEL: AgentModelOption = {
  provider: "codex",
  id: "test-model",
  name: "Test",
  description: "",
  defaultReasoningEffort: "low",
  supportedReasoningEfforts: ["low"],
};
const AGENT: AgentSummary = {
  id: "agent",
  name: "Reporter",
  title: "",
  description: "",
  notifications: false,
  provider: "codex",
  model: MODEL.id,
  reasoningEffort: "low",
  threadId: null,
  workspacePath: "/workspace",
  preview: "",
  updatedAt: null,
  avatarSeed: "agent",
  avatarHue: null,
  avatarUrl: null,
};
const CREATE = {
  action: "create",
  signal: "technique",
  name: "Worker deploys",
  message: "Should I save the D1 step as a skill?",
};
const UPDATE = { ...CREATE, action: "update", skillId: SKILL_ID, name: "Notes" };
const WRITTEN = JSON.stringify({ description: "Deploys a Worker.", instructions: "1. Migrate D1.\n2. Deploy." });
const OLD_QUESTION: ConversationMessage = {
  id: "old-question",
  author: "system",
  source: "system",
  status: "completed",
  createdAt: "2026-12-01T10:00:00.000Z",
  itemType: "skill-suggestion:create",
  text: "Should I save the old method as a skill?",
  skillSuggestion: { name: "Old method" },
};

function message(id: string, author: "user" | "assistant", text: string): ConversationMessage {
  return { id, author, source: author, status: "completed", createdAt: "2026-12-01T10:01:00.000Z", text };
}

async function review(options: {
  mode?: SkillLearningMode;
  skill?: unknown;
  writer?: string;
  learner?: "saves" | "fails" | "none";
}) {
  const shown: ConversationMessage[] = [];
  const saved: LearnedSkillDraft[] = [];
  const learner: SkillLearner = {
    read: () => Effect.succeed({ description: "Notes.", instructions: "Write a list.", revision: 1 }),
    save: (_agentId, draft) =>
      options.learner === "fails"
        ? Effect.fail(new SaveFailed())
        : Effect.sync(() => {
            saved.push(draft);
            return draft.action === "create"
              ? { action: "created", skillId: SKILL_ID, revision: 1, skillName: draft.name }
              : { action: "revised", skillId: draft.skillId, revision: 2, skillName: "Notes" };
          }),
  };
  answers.review = JSON.stringify({ operations: [], skill: options.skill ?? CREATE });
  answers.writer = options.writer ?? WRITTEN;
  const mode = options.mode;
  const memoryReview = new MemoryReview({
    memories: {
      reviewBase: () => ({ epoch: 0, limit: 10, essentialBytes: 0, memories: [] }),
      applyReview: () => [],
    },
    profileClients: new ProfileClients(),
    listAgents: () => [AGENT],
    models: () => Effect.succeed([MODEL]),
    createProfileClient: () => new IdleClient(),
    usageObserver: () => () => {},
    chat: () => [
      OLD_QUESTION,
      message("ask", "user", "Deploy the Worker."),
      message("done", "assistant", "Deployed after the D1 migration."),
    ],
    turnActive: () => false,
    appendSystemMessage: (_agentId, _threadId, line) => shown.push(line),
    skills: () => Effect.succeed([{ skillId: SKILL_ID, name: "Notes" }]),
    ...(mode ? { skillLearning: () => mode } : {}),
    ...(options.learner === "none" ? {} : { skillLearner: learner }),
    redact: (text) => text,
    stopping: () => false,
    interval: () => 1,
  });
  await Effect.runPromise(memoryReview.turnEnded(AGENT.id, null, "completed", false));
  await vi.waitFor(() => expect(answers.prompts.length).toBeGreaterThan(0));
  await new Promise((done) => setTimeout(done, 50));
  await Effect.runPromise(memoryReview.dispose());
  return { shown, saved, prompts: [...answers.prompts] };
}

beforeEach(() => {
  answers.prompts.length = 0;
});

describe("learning never asks", () => {
  it.each([
    { name: "a new skill", run: {}, lines: ["skill-event:created"], saved: 1 },
    { name: "a revised skill", run: { skill: UPDATE }, lines: ["skill-event:revised"], saved: 1 },
    { name: "Automatic", run: { mode: "automatic" as const }, lines: ["skill-event:created"], saved: 1 },
    { name: "a bad writer answer", run: { writer: "Not JSON." }, lines: [], saved: 0 },
    { name: "a failed save", run: { learner: "fails" as const }, lines: [], saved: 0 },
    { name: "no place to save a skill", run: { learner: "none" as const }, lines: [], saved: 0 },
    { name: "Off", run: { mode: "off" as const }, lines: [], saved: 0 },
  ])("shows no question after $name", async ({ run, lines, saved }) => {
    const result = await review(run);
    expect(result.shown.map((line) => line.itemType?.split(":").slice(0, 2).join(":"))).toEqual(lines);
    expect(result.shown.filter((line) => line.skillSuggestion || line.text.includes("?"))).toEqual([]);
    expect(result.saved).toHaveLength(saved);
  });

  it("looks for no skill when it is off or cannot save one", async () => {
    const off = await review({ mode: "off" });
    expect(off.prompts).toHaveLength(1);
    expect(off.prompts[0]).not.toContain("<skills>");
    answers.prompts.length = 0;
    const noLearner = await review({ learner: "none" });
    expect(noLearner.prompts[0]).not.toContain("<skills>");
  });

  it("does not read an old skill question as a saved lesson", async () => {
    const { prompts } = await review({});
    expect(prompts[0]).toContain("<earlier_skill_lines>\n[]\n");
  });

  it("gives no instruction to ask or to offer", () => {
    const texts = [
      skillInstructions(true),
      skillInstructions(false),
      learningReviewRules(3),
      ...[true, false].map((canCreate) =>
        memoryReviewPrompt(AGENT, { epoch: 0, limit: 10, essentialBytes: 0, memories: [] }, [], {
          skills: [],
          earlierSkillLines: [],
          canCreate,
        }),
      ),
    ];
    for (const text of texts) expect(text).not.toMatch(/ask the user|ask to save|user agrees|the question whether/u);
    expect(skillInstructions(false)).toContain("do not offer to save one");
  });
});
