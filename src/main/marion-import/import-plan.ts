import { createHash } from "node:crypto";
import {
  type AgentAvatarShape,
  DEFAULT_AGENT_AVATAR_SHAPE,
  normalizeAgentAvatarShape,
} from "@marion/contracts/agent-berry-avatar";
import type { AgentProviderId } from "@marion/contracts/agent-providers";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentReasoningEffort,
  type AvatarColor,
  isAvatarColor,
  isReasoningEffort,
  MARION_IMPORT_NORMALIZATIONS,
  type MarionImportAction,
  type MarionImportChange,
  type MarionImportCounts,
  type MarionImportNormalization,
  type MarionImportNormalizationId,
  type ModelDefaultProvider,
  type ModelDefaultsChange,
  SKILL_DESCRIPTION_MAX_LENGTH,
  UNIVERSAL_MEMORY_TEXT_LIMIT,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import type { MarionBotsExport, MarionExportBot, MarionExportRoutine, MarionExportSkill } from "./bots-export-parser";

export const MARION_IMPORT_SOURCE = "marion-agent-export";

export type MarionImportEntityKind =
  | "agent"
  | "memory"
  | "skill"
  | "routine"
  | "universal-memory"
  | "universal-skill"
  | "model-defaults";

export function marionLedgerKey(kind: MarionImportEntityKind, sourceId: string): string {
  return `${MARION_IMPORT_SOURCE}:${kind}:${sourceId}`;
}

export interface MarionLedgerEntry {
  localId: string;
  hash: string;
  importedAt: string;
}

export type MarionLedgerEntries = Readonly<Record<string, MarionLedgerEntry>>;

export type MarionSkipReason = "unchanged" | "removed-locally" | "parent-skipped" | "invalid";

export interface PlannedStep<P> {
  key: string;
  kind: MarionImportEntityKind;
  sourceId: string;
  action: MarionImportAction;
  reason: MarionSkipReason | null;
  localId: string | null;
  hash: string;
  payload: P;
}

export interface AgentRuntimePayload {
  provider: AgentProviderId | null;
  model: string | null;
  effort: AgentReasoningEffort | null;
}

export interface AgentProfilePayload {
  name: string;
  title: string;
  description: string;
  instructions: string;
  avatarColor: AvatarColor | null;
  avatarShape: AgentAvatarShape;
  avatarGlow: boolean;
  avatarStemColor: AvatarColor | null;
  executive: boolean;
  pinned: boolean;
  runtime: AgentRuntimePayload;
}

export interface MemoryPayload {
  text: string;
  source: string;
  createdAt: string;
  part: { index: number; total: number } | null;
}

export interface SkillPayload {
  name: string;
  description: string;
  body: string;
}

export interface RoutinePayload {
  name: string;
  instruction: string;
  active: boolean;
  timezone: string;
  expression: string;
}

export interface UniversalMemoryPayload {
  text: string;
  locked: boolean;
}

export interface DuplicateMemory {
  agentSourceId: string;
  memorySourceId: string;
  duplicateOf: string;
  match: "exact" | "near";
}

export interface PlannedAgent {
  profile: PlannedStep<AgentProfilePayload>;
  sourceName: string;
  memories: PlannedStep<MemoryPayload>[];
  skills: PlannedStep<SkillPayload>[];
  routines: PlannedStep<RoutinePayload>[];
  duplicates: DuplicateMemory[];
}

export interface MarionImportPlan {
  exportedAt: string | null;
  modelDefaults: PlannedStep<ModelDefaultsChange> | null;
  universalMemories: PlannedStep<UniversalMemoryPayload>[];
  universalSkills: PlannedStep<SkillPayload>[];
  agents: PlannedAgent[];
  archivedAgents: number;
  normalizations: MarionImportNormalization[];
  counts: MarionImportCounts;
  warnings: string[];
}

export interface MarionImportPlanOptions {
  ledger: MarionLedgerEntries;
  localIds: ReadonlySet<string>;
  normalizations: ReadonlySet<MarionImportNormalizationId>;
  timezone: string;
}

const PROVIDERS: Readonly<Record<string, ModelDefaultProvider>> = {
  gemini: "antigravity",
  antigravity: "antigravity",
  codex: "codex",
  claude: "claude",
};

const NAMED_COLORS: Readonly<Record<string, AvatarColor>> = {
  black: "#2b2b2b",
  gray: "#8e8e8e",
  grey: "#8e8e8e",
  white: "#ffffff",
  brown: "#8a6236",
  red: "#f75d59",
  orange: "#eb7007",
  yellow: "#e5a50a",
  green: "#07b655",
  cyan: "#0eafa2",
  sky: "#06a8d3",
  blue: "#4699fe",
  indigo: "#8688ff",
  violet: "#b474f4",
  purple: "#b474f4",
  magenta: "#dc63c6",
  pink: "#f05b93",
};

const EFFORT_ABOVE_MEDIUM: ReadonlySet<string> = new Set(["high", "xhigh", "max", "ultra"]);
const OLD_APP_PATHS = ["server.log", "marion-agent.db", "~/Library/Application Support/Marion Agent"] as const;
const RUN_ONLY_ON_DATE =
  /\brun only on\b[^.\n]*\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\brun only on\b[^.\n]*\d{4}-\d{2}-\d{2}/iu;
const FIXED_NUMBER = /^\d{1,2}$/u;
const NEAR_DUPLICATE_SIMILARITY = 0.8;
const MAX_WARNINGS = 300;

function hashOf(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

interface StepInput<P> {
  kind: MarionImportEntityKind;
  sourceId: string;
  payload: P;
  hashed?: unknown;
  invalid?: boolean;
  parentSkipped?: boolean;
}

function planStep<P>(input: StepInput<P>, options: MarionImportPlanOptions): PlannedStep<P> {
  const key = marionLedgerKey(input.kind, input.sourceId);
  const hash = hashOf(input.hashed ?? input.payload);
  const entry = options.ledger[key] ?? null;
  const base = { key, kind: input.kind, sourceId: input.sourceId, hash, payload: input.payload };
  if (input.invalid) return { ...base, action: "skip", reason: "invalid", localId: entry?.localId ?? null };
  if (input.parentSkipped)
    return { ...base, action: "skip", reason: "parent-skipped", localId: entry?.localId ?? null };
  if (!entry) return { ...base, action: "create", reason: null, localId: null };
  if (!options.localIds.has(entry.localId))
    return { ...base, action: "skip", reason: "removed-locally", localId: entry.localId };
  if (entry.hash === hash) return { ...base, action: "skip", reason: "unchanged", localId: entry.localId };
  return { ...base, action: "update", reason: null, localId: entry.localId };
}

export function firstWordName(name: string): string {
  const words = name.trim().split(/\s+/u);
  return words.length > 1 && words[0] ? words[0] : name.trim();
}

export function parenthesizedLabel(name: string): string | null {
  const match = /\(([^()]+)\)/u.exec(name);
  const label = match?.[1]?.trim();
  return label ? label : null;
}

export function mappedColor(color: string): AvatarColor | null {
  const value = color.trim().toLowerCase();
  if (isAvatarColor(value)) return value;
  return NAMED_COLORS[value] ?? null;
}

function stemColor(color: string | null): AvatarColor | null {
  const value = color?.trim().toLowerCase() ?? null;
  return isAvatarColor(value) ? value : null;
}

function cleanEffort(value: string | null): AgentReasoningEffort | null {
  const effort = value?.trim().toLowerCase() ?? null;
  return isReasoningEffort(effort) ? effort : null;
}

function isPastOneTimeRoutine(routine: MarionExportRoutine): boolean {
  const fields = routine.schedule.trim().split(/\s+/u);
  const fixedDate = fields.length === 5 && FIXED_NUMBER.test(fields[2] ?? "") && FIXED_NUMBER.test(fields[3] ?? "");
  return (fixedDate && routine.lastRunAt !== null) || RUN_ONLY_ON_DATE.test(routine.prompt);
}

function readsOldAppPaths(routine: MarionExportRoutine): boolean {
  return OLD_APP_PATHS.some((path) => routine.prompt.includes(path));
}

function memoryWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0);
}

function similarity(left: readonly string[], right: readonly string[]): number {
  const a = new Set(left);
  const b = new Set(right);
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

export function duplicateMemories(bot: MarionExportBot): DuplicateMemory[] {
  const seen: { id: string; exact: string; words: string[] }[] = [];
  const duplicates: DuplicateMemory[] = [];
  for (const memory of bot.memories) {
    const words = memoryWords(memory.text);
    const exact = memory.text.replace(/\s+/gu, " ").trim().toLowerCase();
    const same = seen.find((entry) => entry.exact === exact);
    const near = same ? null : seen.find((entry) => similarity(entry.words, words) >= NEAR_DUPLICATE_SIMILARITY);
    const match = same ?? near;
    if (match)
      duplicates.push({
        agentSourceId: bot.id,
        memorySourceId: memory.id,
        duplicateOf: match.id,
        match: same ? "exact" : "near",
      });
    seen.push({ id: memory.id, exact, words });
  }
  return duplicates;
}

function sentencePieces(text: string): string[] {
  return text
    .trim()
    .split(/(?<=[.!?])\s+/u)
    .filter((piece) => piece.length > 0);
}

function fitPieces(pieces: readonly string[], budget: number): string[] {
  const fitted: string[] = [];
  for (const piece of pieces) {
    if (piece.length <= budget) {
      fitted.push(piece);
      continue;
    }
    let current = "";
    for (const word of piece.split(/\s+/u)) {
      for (let start = 0; start < word.length; start += budget) {
        const chunk = word.slice(start, start + budget);
        const joined = current ? `${current} ${chunk}` : chunk;
        if (joined.length <= budget) current = joined;
        else {
          fitted.push(current);
          current = chunk;
        }
      }
    }
    if (current) fitted.push(current);
  }
  return fitted;
}

function packPieces(pieces: readonly string[], budget: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const piece of pieces) {
    const joined = current ? `${current} ${piece}` : piece;
    if (joined.length <= budget) current = joined;
    else {
      if (current) parts.push(current);
      current = piece;
    }
  }
  if (current) parts.push(current);
  return parts;
}

export function splitMemoryText(text: string, limit: number): string[] {
  if (text.length <= limit) return [text];
  let total = 2;
  for (;;) {
    const budget = limit - ` (part ${total}/${total})`.length;
    const parts = packPieces(fitPieces(sentencePieces(text), budget), budget);
    if (parts.length <= total) return parts.map((part, index) => `${part} (part ${index + 1}/${parts.length})`);
    total = parts.length;
  }
}

function skillNameCounts(exported: MarionBotsExport): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (name: string) => counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  for (const skill of exported.universalSkills) add(skill.name);
  for (const bot of exported.bots) for (const skill of bot.skills) add(skill.name);
  return counts;
}

function skillPayload(skill: MarionExportSkill, name: string): SkillPayload {
  return { name, description: skill.description.trim(), body: skill.body };
}

function validSkill(payload: SkillPayload): boolean {
  return (
    payload.name.trim().length > 0 &&
    payload.name.length <= 80 &&
    payload.description.length > 0 &&
    payload.description.length <= SKILL_DESCRIPTION_MAX_LENGTH
  );
}

interface BotDecision {
  name: string;
  title: string;
  effort: AgentReasoningEffort | null;
}

function botDecision(bot: MarionExportBot, chosen: ReadonlySet<MarionImportNormalizationId>): BotDecision {
  const short = firstWordName(bot.name);
  const label = parenthesizedLabel(bot.name);
  const storedEffort = cleanEffort(bot.chatEffort);
  const lowersEffort = bot.chatProvider !== null && storedEffort !== null && EFFORT_ABOVE_MEDIUM.has(storedEffort);
  return {
    name: chosen.has("short-names") ? short : bot.name,
    title: bot.job.trim() === "" && label && chosen.has("label-from-name") ? label : bot.job.trim(),
    effort: lowersEffort && chosen.has("medium-effort") ? "medium" : storedEffort,
  };
}

function normalizationProposals(exported: MarionBotsExport): MarionImportNormalization[] {
  const changes: Record<MarionImportNormalizationId, MarionImportChange[]> = {
    "medium-effort": [],
    "short-names": [],
    "label-from-name": [],
    "disable-past-one-time-routines": [],
    "disable-old-path-routines": [],
  };
  for (const bot of exported.bots) {
    const effort = cleanEffort(bot.chatEffort);
    if (bot.chatProvider !== null && effort !== null && EFFORT_ABOVE_MEDIUM.has(effort))
      changes["medium-effort"].push({ subject: bot.name, from: effort, to: "medium" });
    const short = firstWordName(bot.name);
    if (short !== bot.name.trim()) changes["short-names"].push({ subject: bot.name, from: bot.name, to: short });
    const label = parenthesizedLabel(bot.name);
    if (bot.job.trim() === "" && label) changes["label-from-name"].push({ subject: bot.name, from: "", to: label });
    for (const routine of bot.routines) {
      if (!routine.enabled) continue;
      if (isPastOneTimeRoutine(routine))
        changes["disable-past-one-time-routines"].push({ subject: bot.name, from: routine.name, to: "off" });
      else if (readsOldAppPaths(routine))
        changes["disable-old-path-routines"].push({ subject: bot.name, from: routine.name, to: "off" });
    }
  }
  return MARION_IMPORT_NORMALIZATIONS.flatMap((id) => (changes[id].length > 0 ? [{ id, changes: changes[id] }] : []));
}

function runtimeFor(
  bot: MarionExportBot,
  effort: AgentReasoningEffort | null,
  warnings: string[],
): AgentRuntimePayload {
  if (bot.chatProvider === null) return { provider: null, model: null, effort: null };
  const provider = PROVIDERS[bot.chatProvider.trim().toLowerCase()] ?? null;
  if (!provider) {
    warnings.push(sourceText("error.import.marionProviderUnknown", { name: bot.name, provider: bot.chatProvider }));
    return { provider: null, model: null, effort: null };
  }
  if (bot.model === null) {
    warnings.push(sourceText("error.import.marionModelMissing", { name: bot.name }));
    return { provider: null, model: null, effort: null };
  }
  return { provider, model: bot.model, effort };
}

function profilePayload(
  bot: MarionExportBot,
  decision: BotDecision,
  executive: boolean,
  warnings: string[],
): AgentProfilePayload {
  const color = mappedColor(bot.color);
  if (!color) warnings.push(sourceText("error.import.marionColorUnknown", { name: bot.name, color: bot.color }));
  const shape = normalizeAgentAvatarShape(bot.shape);
  if (!shape) warnings.push(sourceText("error.import.marionShapeUnknown", { name: bot.name, shape: bot.shape }));
  if (bot.description.length > INPUT_LIMITS.agentDescription)
    warnings.push(
      sourceText("error.import.marionDescriptionLong", { name: bot.name, limit: INPUT_LIMITS.agentDescription }),
    );
  for (const integration of bot.integrations)
    warnings.push(sourceText("error.import.marionIntegration", { name: bot.name, integration }));
  if (bot.hidden) warnings.push(sourceText("error.import.marionHidden", { name: bot.name }));
  return {
    name: decision.name.slice(0, INPUT_LIMITS.agentName),
    title: decision.title.slice(0, INPUT_LIMITS.agentTitle),
    description: bot.description.slice(0, INPUT_LIMITS.agentDescription),
    instructions: bot.instructions,
    avatarColor: color,
    avatarShape: shape ?? DEFAULT_AGENT_AVATAR_SHAPE,
    avatarGlow: bot.glow,
    avatarStemColor: stemColor(bot.stemColor),
    executive,
    pinned: bot.pinned,
    runtime: runtimeFor(bot, decision.effort, warnings),
  };
}

function routinePayload(
  bot: MarionExportBot,
  routine: MarionExportRoutine,
  options: MarionImportPlanOptions,
  warnings: string[],
): RoutinePayload {
  const pastOneTime = isPastOneTimeRoutine(routine);
  const oldPaths = readsOldAppPaths(routine);
  if (oldPaths)
    warnings.push(sourceText("error.import.marionRoutineOldPaths", { name: bot.name, routine: routine.name }));
  const disabled =
    (pastOneTime && options.normalizations.has("disable-past-one-time-routines")) ||
    (oldPaths && options.normalizations.has("disable-old-path-routines"));
  if (routine.triggerId !== null || routine.triggerConfig !== null)
    warnings.push(sourceText("error.import.marionRoutineTrigger", { name: bot.name, routine: routine.name }));
  return {
    name: routine.name.slice(0, INPUT_LIMITS.routineName),
    instruction: routine.prompt,
    active: routine.enabled && !disabled,
    timezone: routine.timezone ?? options.timezone,
    expression: routine.schedule.trim(),
  };
}

function botOrder(left: MarionExportBot, right: MarionExportBot): number {
  const a = left.sortPosition ?? Number.POSITIVE_INFINITY;
  const b = right.sortPosition ?? Number.POSITIVE_INFINITY;
  if (a !== b) return a < b ? -1 : 1;
  return (left.createdAt ?? "").localeCompare(right.createdAt ?? "");
}

function planBot(
  bot: MarionExportBot,
  executive: boolean,
  skillCounts: ReadonlyMap<string, number>,
  options: MarionImportPlanOptions,
  warnings: string[],
): PlannedAgent {
  const decision = botDecision(bot, options.normalizations);
  const profile = planStep(
    { kind: "agent", sourceId: bot.id, payload: profilePayload(bot, decision, executive, warnings) },
    options,
  );
  const parentSkipped = profile.action === "skip" && profile.reason !== "unchanged";
  const memories = bot.memories.flatMap((memory) => {
    const empty = memory.text.trim().length === 0;
    const parts = empty ? [memory.text] : splitMemoryText(memory.text, INPUT_LIMITS.agentMemoryText);
    if (empty) warnings.push(sourceText("error.import.marionMemoryEmpty", { name: bot.name, id: memory.id }));
    if (parts.length > 1)
      warnings.push(
        sourceText("error.import.marionMemorySplit", {
          name: bot.name,
          id: memory.id,
          limit: INPUT_LIMITS.agentMemoryText,
          count: parts.length,
        }),
      );
    return parts.map((text, index) => {
      const part = parts.length > 1 ? { index: index + 1, total: parts.length } : null;
      const payload = { text, source: memory.source, createdAt: memory.createdAt, part };
      const sourceId = part ? `${memory.id}#${part.index}` : memory.id;
      return planStep({ kind: "memory", sourceId, payload, hashed: text, invalid: empty, parentSkipped }, options);
    });
  });
  const skills = bot.skills.map((skill) => {
    const shared = (skillCounts.get(skill.name.toLowerCase()) ?? 0) > 1;
    const name = shared ? `${skill.name} (${firstWordName(bot.name)})` : skill.name;
    if (shared)
      warnings.push(sourceText("error.import.marionSkillRenamed", { name: bot.name, skill: skill.name, to: name }));
    const payload = skillPayload(skill, name);
    const invalid = !validSkill(payload);
    if (invalid) warnings.push(sourceText("error.import.marionSkillInvalid", { name: bot.name, skill: skill.name }));
    return planStep({ kind: "skill", sourceId: skill.id, payload, invalid, parentSkipped }, options);
  });
  const routines = bot.routines.map((routine) =>
    planStep(
      {
        kind: "routine",
        sourceId: routine.id,
        payload: routinePayload(bot, routine, options, warnings),
        invalid: routine.schedule.trim().length === 0 || routine.prompt.trim().length === 0,
        parentSkipped,
      },
      options,
    ),
  );
  if (profile.reason === "removed-locally")
    warnings.push(sourceText("error.import.marionAgentRemoved", { name: bot.name }));
  return { profile, sourceName: bot.name, memories, skills, routines, duplicates: duplicateMemories(bot) };
}

function modelDefaultsStep(
  exported: MarionBotsExport,
  options: MarionImportPlanOptions,
): PlannedStep<ModelDefaultsChange> | null {
  const change: ModelDefaultsChange = {};
  const provider = exported.defaultChatProvider ? PROVIDERS[exported.defaultChatProvider.toLowerCase()] : undefined;
  if (provider) change.provider = provider;
  const providers: NonNullable<ModelDefaultsChange["providers"]> = {};
  for (const entry of exported.providerDefaults) {
    const target = PROVIDERS[entry.provider.toLowerCase()];
    const effort = cleanEffort(entry.effort);
    if (!target || entry.model === null) continue;
    providers[target] = { model: entry.model, ...(effort ? { effort } : {}) };
  }
  if (Object.keys(providers).length > 0) change.providers = providers;
  if (Object.keys(change).length === 0) return null;
  return planStep({ kind: "model-defaults", sourceId: "global", payload: change }, options);
}

function countSteps(steps: readonly PlannedStep<unknown>[]): MarionImportCounts {
  const counts: MarionImportCounts = { create: 0, update: 0, skip: 0 };
  for (const step of steps) counts[step.action] += 1;
  return counts;
}

export function planSteps(plan: Omit<MarionImportPlan, "counts">): PlannedStep<unknown>[] {
  return [
    ...(plan.modelDefaults ? [plan.modelDefaults] : []),
    ...plan.universalMemories,
    ...plan.universalSkills,
    ...plan.agents.flatMap((agent) => [agent.profile, ...agent.memories, ...agent.skills, ...agent.routines]),
  ];
}

export function planMarionImport(exported: MarionBotsExport, options: MarionImportPlanOptions): MarionImportPlan {
  const warnings: string[] = [];
  const universalMemories = exported.universalMemories.map((memory) => {
    const invalid = memory.text.trim().length === 0 || memory.text.length > UNIVERSAL_MEMORY_TEXT_LIMIT;
    if (invalid) warnings.push(sourceText("error.import.marionUniversalMemoryLong", { id: memory.id }));
    return planStep(
      { kind: "universal-memory", sourceId: memory.id, payload: { text: memory.text, locked: true }, invalid },
      options,
    );
  });
  const skillCounts = skillNameCounts(exported);
  const universalSkills = exported.universalSkills.map((skill) => {
    const payload = skillPayload(skill, skill.name);
    const invalid = !validSkill(payload);
    if (invalid) warnings.push(sourceText("error.import.marionUniversalSkillInvalid", { skill: skill.name }));
    return planStep({ kind: "universal-skill", sourceId: skill.id, payload, invalid }, options);
  });
  const executiveId = exported.bots.find((bot) => bot.role === "executive" || bot.isPrimary)?.id ?? null;
  const executives = exported.bots.filter((bot) => bot.role === "executive" || bot.isPrimary);
  if (executives.length > 1)
    warnings.push(
      sourceText("error.import.marionManyExecutives", { name: executives[0]?.name ?? "", count: executives.length }),
    );
  const agents = [...exported.bots]
    .sort(botOrder)
    .map((bot) => planBot(bot, bot.id === executiveId, skillCounts, options, warnings));
  const partial = {
    exportedAt: exported.exportedAt,
    modelDefaults: modelDefaultsStep(exported, options),
    universalMemories,
    universalSkills,
    agents,
    archivedAgents: exported.archivedBotCount,
    normalizations: normalizationProposals(exported),
    warnings: warnings.slice(0, MAX_WARNINGS),
  };
  if (exported.archivedBotCount > 0)
    partial.warnings.push(sourceText("error.import.marionArchived", { count: exported.archivedBotCount }));
  return { ...partial, counts: countSteps(planSteps(partial)) };
}
