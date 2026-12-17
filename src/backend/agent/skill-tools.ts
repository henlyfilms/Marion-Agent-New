import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type {
  CreateLocalSkillInput,
  InstalledSkill,
  LocalSkillRevisionInput,
  MarketplaceSkillDetail,
  ReviseLocalSkillInput,
  SetEnabledSkillInput,
  SkillConversationEvent,
  UninstallSkillInput,
} from "@marion/contracts/ipc";
import { GITHUB_SKILL_ID_MAX_LENGTH } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import { ToolOperationFailed, toolStep } from "./tool-operation";

const sourcePath = z.string().min(1).max(INPUT_LIMITS.path);
const skillId = z.string().regex(/^local-skill-[\da-f-]{36}$/u);
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const createSkillSchema = z.object({ sourcePath }).strict();
export const reviseSkillSchema = z.object({ skillId, expectedRevision: revision, sourcePath }).strict();
export const readSkillSchema = z.object({ skillId, revision: revision.optional() }).strict();
const listSkillsSchema = z
  .object({
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Words or a meaning. The best matching skills come first."),
  })
  .strict();
const PATCH_TEXT_LIMIT = 20_000;
const patchSkillSchema = z
  .object({
    skillId,
    expectedRevision: revision,
    find: z
      .string()
      .min(1)
      .max(PATCH_TEXT_LIMIT)
      .describe("Exact text of SKILL.md to replace, with enough lines around it to match once."),
    replace: z.string().max(PATCH_TEXT_LIMIT).describe("The new text. Empty removes the match."),
    replaceAll: z.boolean().optional().describe("Replace every match instead of exactly one."),
  })
  .strict();
const restoreSkillRevisionSchema = z
  .object({ skillId, expectedRevision: revision, revision: revision.describe("The earlier revision to restore.") })
  .strict();

export type PatchLocalSkillInput = z.infer<typeof patchSkillSchema> & { agentId: string };
export type RestoreLocalSkillInput = z.infer<typeof restoreSkillRevisionSchema> & { agentId: string };

export interface SkillTextPatch {
  find: string;
  replace: string;
  replaceAll?: boolean | undefined;
}

export type SkillTextPatchResult =
  | { ok: true; text: string; replacements: number }
  | { ok: false; reason: "not-found" | "ambiguous" | "unchanged"; message: string };

function occurrences(text: string, find: string) {
  let count = 0;
  for (let index = text.indexOf(find); index !== -1; index = text.indexOf(find, index + find.length)) count += 1;
  return count;
}

export function patchSkillText(text: string, patch: SkillTextPatch): SkillTextPatchResult {
  const count = occurrences(text, patch.find);
  if (count === 0)
    return {
      ok: false,
      reason: "not-found",
      message: "The find text is not in SKILL.md. Read the skill again and copy the exact text.",
    };
  if (count > 1 && patch.replaceAll !== true)
    return {
      ok: false,
      reason: "ambiguous",
      message: `The find text matches ${count} times in SKILL.md. Add lines around it so it matches once, or set replaceAll.`,
    };
  const next =
    patch.replaceAll === true
      ? text.split(patch.find).join(patch.replace)
      : text.replace(patch.find, () => patch.replace);
  if (next === text) return { ok: false, reason: "unchanged", message: "The patch does not change SKILL.md." };
  return { ok: true, text: next, replacements: count };
}
const targetAgentId = z
  .string()
  .trim()
  .min(1)
  .max(INPUT_LIMITS.identifier)
  .describe("Stable id of the agent to change, from list_agents. Omit it to change your own agent.")
  .optional();
const installedSkillId = z.string().trim().min(1).max(GITHUB_SKILL_ID_MAX_LENGTH);
export const installLocalSkillSchema = z.object({ agentId: targetAgentId, skillId, revision }).strict();
const setSkillEnabledSchema = z
  .object({ agentId: targetAgentId, skillId: installedSkillId, enabled: z.boolean() })
  .strict();
const uninstallSkillSchema = z.object({ agentId: targetAgentId, skillId: installedSkillId }).strict();

export interface UnreadableLocalSkill {
  skillId: string;
  error: string;
}

export interface LocalSkillListing {
  skills: MarketplaceSkillDetail[];
  unreadable: UnreadableLocalSkill[];
}

export interface LocalSkillTools {
  create(input: CreateLocalSkillInput): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  revise(input: ReviseLocalSkillInput): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  patch(input: PatchLocalSkillInput): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  restore(input: RestoreLocalSkillInput): Effect.Effect<MarketplaceSkillDetail, ToolOperationFailed>;
  list(): Effect.Effect<LocalSkillListing, ToolOperationFailed>;
  get(
    input: LocalSkillRevisionInput,
  ): Effect.Effect<MarketplaceSkillDetail & { archivePath: string }, ToolOperationFailed>;
  install(
    input: LocalSkillRevisionInput & { agentId: string; revision: number },
  ): Effect.Effect<InstalledSkill, ToolOperationFailed>;
  listInstalled(agentId: string): Effect.Effect<InstalledSkill[], ToolOperationFailed>;
  setEnabled(input: SetEnabledSkillInput): Effect.Effect<InstalledSkill, ToolOperationFailed>;
  uninstall(input: UninstallSkillInput): Effect.Effect<void, ToolOperationFailed>;
}

export const LOCAL_SKILL_TOOL_DEFINITIONS = [
  {
    name: "create_skill",
    description:
      "Create a reusable local skill from a folder inside your workspace when the user asks, or on your own when you find a recurring, high-value workflow or standard that no skill covers. Follow marion-skill-creator. Keep it generic: no personal data, secrets, dates or one-time details. Saves to the shared local library and installs for you. Does not publish or execute scripts.",
    shape: createSkillSchema.shape,
  },
  {
    name: "revise_skill",
    description:
      "Publish a local skill revision from a workspace folder when the user asks. Read first; supply expectedRevision. Installs for you only. Never edit installed copies: it blocks updates.",
    shape: reviseSkillSchema.shape,
  },
  {
    name: "patch_skill",
    description:
      "Refine one part of a local skill's SKILL.md in place: exact find and replace, no folder needed. Read the skill first and supply expectedRevision. The find text must match once unless replaceAll is set. Publishes the next revision and installs it for you; earlier revisions stay. Use it for a small fix; use revise_skill to rewrite files.",
    shape: patchSkillSchema.shape,
  },
  {
    name: "restore_skill_revision",
    description:
      "Undo a local skill change: publish an earlier revision again as the next revision, and install it for you. Supply expectedRevision (the current one) and the earlier revision to restore. History is kept.",
    shape: restoreSkillRevisionSchema.shape,
  },
  {
    name: "list_local_skills",
    description:
      "List shared skills stored on this computer, including their current revisions. Give a query to put the best matches first.",
    shape: listSkillsSchema.shape,
  },
  {
    name: "read_local_skill",
    description: "Read a local skill's instructions, file list and revision before using or revising it.",
    shape: readSkillSchema.shape,
  },
  {
    name: "install_local_skill",
    description:
      "Install a selected local skill revision for yourself or another local agent when the user asks to add or update it. Omit agentId for yourself. Preserves disabled state and refuses to overwrite modified files.",
    shape: installLocalSkillSchema.shape,
  },
  {
    name: "set_skill_enabled",
    description:
      "Turn an installed skill on or off for yourself or another local agent. Omit agentId for yourself. Get the skillId from read_agent. Refuses to turn off a skill whose files were changed.",
    shape: setSkillEnabledSchema.shape,
  },
  {
    name: "uninstall_skill",
    description:
      "Remove an installed skill from yourself or another local agent when the user asks. Omit agentId for yourself. Get the skillId from read_agent. Refuses to remove a skill whose files were changed; only the user can remove those. Cannot remove a workspace folder skill. The local library keeps the skill.",
    shape: uninstallSkillSchema.shape,
  },
];

function skillToolSummary(skill: MarketplaceSkillDetail) {
  return {
    id: skill.id,
    slug: skill.slug,
    name: skill.name,
    description: skill.description,
    version: skill.version,
    updatedAt: skill.updatedAt,
  };
}

function skillToolDetail(skill: MarketplaceSkillDetail) {
  return {
    ...skillToolSummary(skill),
    files: skill.files,
    instructions: skill.instructions,
    ...(skill.examplePrompt ? { examplePrompt: skill.examplePrompt } : {}),
  };
}

export const runLocalSkillTool = Effect.fn("SkillTools.run")(function* (
  api: LocalSkillTools,
  agentId: string,
  tool: string,
  args: unknown,
  targetAgent: (agentId: string | undefined) => string,
  onChanged?: (event: SkillConversationEvent) => void,
  rankSkills?: (query: string, skills: readonly MarketplaceSkillDetail[]) => Effect.Effect<MarketplaceSkillDetail[]>,
) {
  switch (tool) {
    case "create_skill": {
      const input = yield* toolStep(() => createSkillSchema.parse(args));
      const skill = yield* api.create({ agentId, ...input });
      onChanged?.({ action: "created", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return skillToolDetail(skill);
    }
    case "revise_skill": {
      const input = yield* toolStep(() => reviseSkillSchema.parse(args));
      const skill = yield* api.revise({ agentId, ...input });
      onChanged?.({ action: "revised", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return skillToolDetail(skill);
    }
    case "patch_skill": {
      const input = yield* toolStep(() => patchSkillSchema.parse(args));
      const skill = yield* api.patch({ agentId, ...input });
      onChanged?.({ action: "revised", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return { ...skillToolSummary(skill), previousRevision: input.expectedRevision };
    }
    case "restore_skill_revision": {
      const input = yield* toolStep(() => restoreSkillRevisionSchema.parse(args));
      const skill = yield* api.restore({ agentId, ...input });
      onChanged?.({ action: "revised", skillId: skill.id, revision: skill.version, skillName: skill.name });
      return { ...skillToolSummary(skill), restoredRevision: input.revision };
    }
    case "read_local_skill": {
      const input = yield* toolStep(() => readSkillSchema.parse(args));
      const skill = yield* api.get({
        skillId: input.skillId,
        ...(input.revision === undefined ? {} : { revision: input.revision }),
      });
      return { ...skillToolDetail(skill), archivePath: skill.archivePath };
    }
    case "install_local_skill": {
      const input = yield* toolStep(() => installLocalSkillSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      const skill = yield* api.install({ ...input, agentId: target });
      onChanged?.({
        action: "installed",
        skillId: skill.skillId,
        revision: skill.installedVersion,
        skillName: skill.name,
      });
      return skill;
    }
    case "list_local_skills": {
      const input = yield* toolStep(() => listSkillsSchema.parse(args ?? {}));
      const { skills: all, unreadable } = yield* api.list();
      const skills = input.query && rankSkills ? yield* rankSkills(input.query, all) : all;
      const listed = skills.map(skillToolSummary);
      return unreadable.length ? { skills: listed, unreadable } : listed;
    }
    case "set_skill_enabled": {
      const input = yield* toolStep(() => setSkillEnabledSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      return yield* api.setEnabled({ ...input, agentId: target });
    }
    case "uninstall_skill": {
      const input = yield* toolStep(() => uninstallSkillSchema.parse(args));
      const target = yield* toolStep(() => targetAgent(input.agentId));
      const installed = yield* api.listInstalled(target);
      if (!installed.some((skill) => skill.skillId === input.skillId && skill.origin !== "workspace")) {
        return yield* new ToolOperationFailed({ cause: new Error(sourceText("error.skill.notFound")) });
      }
      yield* api.uninstall({ agentId: target, skillId: input.skillId });
      return { agentId: target, skillId: input.skillId, removed: true };
    }
    default:
      return yield* new ToolOperationFailed({ cause: new Error("Unknown local skill tool.") });
  }
});
