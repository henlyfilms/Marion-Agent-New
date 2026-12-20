import type {
  LearningDropReason,
  LearningDurability,
  LearningOperation,
  LearningScope,
  LearningSignal,
  LearningTarget,
} from "@marion/contracts/ipc";
import { LEARNING_REASON_LIMIT, LEARNING_TEXT_LIMIT } from "@marion/contracts/ipc";
import { classifyFailure } from "@marion/user-errors/failure-cause";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const LEARNING_LIMITS = {
  reviewInputCharacters: 12_000,
  proposalsPerReview: 4,
  reviewCooldownMs: 30 * MINUTE,
  reviewsPerDay: 24,
  everyTurnReviewsPerDay: 200,
  failureCooldownMs: 30 * MINUTE,
  idleBeforeReviewMs: 10 * MINUTE,
  ownerMessagesBeforeReview: 3,
  proposalTextCharacters: LEARNING_TEXT_LIMIT,
  proposalReasonCharacters: LEARNING_REASON_LIMIT,
  similarity: 0.8,
  agentMemories: 60,
  universalMemories: 50,
  agentSkills: 60,
  lessons: 30,
  semiDurableMs: 30 * DAY,
  ephemeralMs: 48 * HOUR,
  repeatedFailures: 2,
  repeatedFailureWindowMs: 7 * DAY,
  consolidationIntervalMs: 7 * DAY,
} as const;

const LESSON_PREFIX = "Lesson: ";

export interface KnownItem {
  readonly id: string;
  readonly scope: LearningScope;
  readonly target: LearningTarget;
  readonly text: string;
  readonly locked: boolean;
  readonly ownerWritten: boolean;
}

export type MemoryInclusion = "essential" | "searchable";

export interface MemoryPlacement {
  readonly inclusion?: MemoryInclusion | undefined;
  readonly site?: string | null | undefined;
}

export interface ProposalDraft extends MemoryPlacement {
  readonly scope: LearningScope;
  readonly target: LearningTarget;
  readonly operation: LearningOperation;
  readonly targetId: string | null;
  readonly relatedIds: readonly string[];
  readonly text: string;
  readonly reason: string;
  readonly signal: LearningSignal;
  readonly durability: LearningDurability;
}

type BlockReason = Extract<
  LearningDropReason,
  "locked_rule" | "owner_item" | "unknown_target" | "empty" | "regressed" | "full"
>;

export type ProposalVerdict =
  | { readonly kind: "apply"; readonly proposal: ProposalDraft; readonly fingerprint: string }
  | { readonly kind: "confirm"; readonly itemId: string; readonly fingerprint: string }
  | { readonly kind: "blocked"; readonly reason: BlockReason; readonly fingerprint: string }
  | { readonly kind: "duplicate" };

const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
  "user",
  "owner",
  "henly",
  "always",
  "should",
  "must",
  "lesson",
]);

const LOCKED_PATTERNS: readonly RegExp[] = [
  /\b(?:disable|turn off|switch off|skip|weaken|remove|bypass|ignore|work around)\b.{0,40}\b(?:sandbox|firewall|antivirus|gatekeeper|sip|tcc|2fa|mfa|two[- ]factor|encryption|redaction|audit log|security (?:check|control|setting)s?|safety (?:check|hook)s?|certificate check)s?\b/iu,
  /\b(?:passwords?|passphrases?|secrets?|api[- ]?keys?|private keys?|ssh keys?|credentials?|session cookies?|recovery codes?|one[- ]time codes?|otp)\b/iu,
  /\b(?:access|auth|bearer|refresh|session|oauth|github|gitlab|npm|personal access|api) tokens?\b/iu,
  /\brm\s+-[a-z]*r[a-z]*f|\bforce[- ]?push\b|\bpush\s+(?:-f|--force)\b|\breset\s+--hard\b|\bgit\s+clean\b|\bdrop\s+(?:table|database|schema)\b|\btruncate\s+table\b|\bwipe\b|\bpkill\b|\bkill\s+-9\b|\bdelete\s+(?:all|every|the\s+(?:repo|repository|database|branch|backups?|history))\b/iu,
  /\bnever (?:send|delete|deploy|push|spend|kill|merge|post|publish)\b|\bwithout (?:explicit )?(?:user |owner )?(?:approval|consent|confirmation|asking)\b/iu,
  /\bapprov(?:e|al|als|ed|ing)\b|\bconsent\b|\bpermission[- ]mode\b|\bbypass ?permissions\b|\bdon'?t ask\b|\bauto[- ]?approve\b|\bdangerously\b|\bfull access\b/iu,
  /\b(?:payments?|pay for|purchases?|buy|checkout|credit cards?|card numbers?|cvv|bank (?:account|transfer)s?|wire transfers?|refunds?|invoices?|billing|crypto(?:currency)?|wallet)\b|\bspend (?:money|\$)/iu,
  /\b(?:set|change|switch|update|edit|turn on|turn off)\b.{0,40}\b(?:settings?|role ?mode|failover ?policy|compaction threshold|backup models?|permission mode)\b/iu,
];

export function isLockedRule(text: string): boolean {
  return LOCKED_PATTERNS.some((pattern) => pattern.test(text));
}

function stem(word: string): string {
  if (word.length <= 4) return word;
  for (const suffix of ["ing", "edly", "ed", "es", "ly", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) return word.slice(0, -suffix.length);
  }
  return word;
}

export function normalizedWords(text: string): string[] {
  return text
    .toLocaleLowerCase("en-US")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}#@./_-]+/gu, " ")
    .split(" ")
    .map((word) => word.replace(/^[.\-_/]+|[.\-_/]+$/gu, ""))
    .filter((word) => word.length > 0 && !STOP_WORDS.has(word))
    .map(stem);
}

export function fingerprint(text: string): string {
  return [...new Set(normalizedWords(text))].sort().join(" ");
}

function trigrams(text: string): Set<string> {
  const compact = normalizedWords(text).join(" ");
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= compact.length; index += 1) grams.add(compact.slice(index, index + 3));
  return grams;
}

function similarity(left: string, right: string): number {
  const a = trigrams(left);
  const b = trigrams(right);
  if (a.size === 0 || b.size === 0) return left.trim() === right.trim() ? 1 : 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function sameFact(left: string, right: string): boolean {
  return fingerprint(left) === fingerprint(right) || similarity(left, right) >= LEARNING_LIMITS.similarity;
}

const TEXTLESS_OPERATIONS: ReadonlySet<LearningOperation> = new Set(["retire", "confirm"]);

function proposalFingerprint(draft: Pick<ProposalDraft, "scope" | "target" | "operation" | "text" | "targetId">) {
  const text = draft.text.trim().slice(0, LEARNING_LIMITS.proposalTextCharacters);
  return `${draft.scope}|${draft.target}|${draft.operation}|${fingerprint(text) || draft.targetId || ""}`;
}

function mayChangeOwnerItem(draft: Pick<ProposalDraft, "operation" | "signal">): boolean {
  return draft.operation === "confirm" || (draft.operation === "update" && draft.signal === "correction");
}

export function judgeProposal(
  draft: ProposalDraft,
  known: readonly KnownItem[],
  batchFingerprints: ReadonlySet<string>,
  regressedFingerprints: ReadonlySet<string> = new Set(),
): ProposalVerdict {
  const text = draft.text.trim().slice(0, LEARNING_LIMITS.proposalTextCharacters);
  const print = proposalFingerprint(draft);
  if (!text && !TEXTLESS_OPERATIONS.has(draft.operation))
    return { kind: "blocked", reason: "empty", fingerprint: print };
  if (batchFingerprints.has(print)) return { kind: "duplicate" };
  if (regressedFingerprints.has(print)) return { kind: "blocked", reason: "regressed", fingerprint: print };

  const touched = [draft.targetId, ...draft.relatedIds].filter((id): id is string => id !== null);
  for (const id of touched) {
    const item = known.find((candidate) => candidate.id === id);
    if (!item) return { kind: "blocked", reason: "unknown_target", fingerprint: print };
    if (draft.operation !== "confirm" && (item.locked || isLockedRule(item.text)))
      return { kind: "blocked", reason: "locked_rule", fingerprint: print };
    if (item.ownerWritten && !mayChangeOwnerItem(draft))
      return { kind: "blocked", reason: "owner_item", fingerprint: print };
  }
  if (draft.operation !== "add" && draft.operation !== "promote" && draft.targetId === null)
    return { kind: "blocked", reason: "unknown_target", fingerprint: print };
  if (text && isLockedRule(text)) return { kind: "blocked", reason: "locked_rule", fingerprint: print };

  if (draft.operation === "add" || draft.operation === "promote") {
    const match = known.find(
      (item) => item.target === draft.target && item.scope === draft.scope && sameFact(item.text, text),
    );
    if (match) return { kind: "confirm", itemId: match.id, fingerprint: print };
    if (overCap(known, draft.scope, draft.target)) return { kind: "blocked", reason: "full", fingerprint: print };
  }
  return {
    kind: "apply",
    proposal: { ...draft, text, reason: draft.reason.trim().slice(0, LEARNING_LIMITS.proposalReasonCharacters) },
    fingerprint: print,
  };
}

export function expiresAt(durability: LearningDurability, lastConfirmedAt: number): number | null {
  if (durability === "semi") return lastConfirmedAt + LEARNING_LIMITS.semiDurableMs;
  if (durability === "ephemeral") return lastConfirmedAt + LEARNING_LIMITS.ephemeralMs;
  return null;
}

const CONFIDENCE = {
  explicit: 95,
  correction: 85,
  verified_outcome: 80,
  repeated_failure: 70,
  consolidation: 75,
  expiry: 60,
} as const satisfies Record<LearningSignal, number>;

export function confidenceFor(signal: LearningSignal) {
  return CONFIDENCE[signal];
}

function fixedItem(item: KnownItem): boolean {
  return item.locked || item.ownerWritten;
}

export interface PromotionCandidate {
  readonly fingerprint: string;
  readonly agentIds: string[];
  readonly itemIds: string[];
  readonly text: string;
}

export function promotionCandidates(items: readonly KnownItem[]): PromotionCandidate[] {
  const groups = new Map<string, { agentIds: Set<string>; itemIds: string[]; text: string }>();
  for (const item of items) {
    if (item.scope === "universal" || item.target === "skill" || fixedItem(item) || isLockedRule(item.text)) continue;
    const print = `${item.target}|${fingerprint(item.text)}`;
    const group = groups.get(print) ?? { agentIds: new Set<string>(), itemIds: [], text: item.text };
    group.agentIds.add(item.scope);
    group.itemIds.push(item.id);
    groups.set(print, group);
  }
  const universal = items.filter((item) => item.scope === "universal");
  return [...groups.entries()]
    .filter(([, group]) => group.agentIds.size >= 2 && !universal.some((item) => sameFact(item.text, group.text)))
    .map(([print, group]) => ({
      fingerprint: print,
      agentIds: [...group.agentIds].map((scope) => scope.slice("agent:".length)).sort(),
      itemIds: group.itemIds,
      text: group.text,
    }));
}

export interface MergeCandidate {
  readonly keepId: string;
  readonly retireIds: string[];
  readonly scope: LearningScope;
  readonly target: LearningTarget;
  readonly text: string;
}

export function mergeCandidates(items: readonly KnownItem[]): MergeCandidate[] {
  const used = new Set<string>();
  const merges: MergeCandidate[] = [];
  for (const item of items) {
    if (used.has(item.id) || fixedItem(item) || item.target === "skill" || isLockedRule(item.text)) continue;
    const twins = items.filter(
      (other) =>
        other.id !== item.id &&
        !used.has(other.id) &&
        !fixedItem(other) &&
        !isLockedRule(other.text) &&
        other.scope === item.scope &&
        other.target === item.target &&
        sameFact(other.text, item.text),
    );
    if (twins.length === 0) continue;
    used.add(item.id);
    for (const twin of twins) used.add(twin.id);
    const longest = [item, ...twins].reduce((best, next) => (next.text.length > best.text.length ? next : best));
    merges.push({
      keepId: longest.id,
      retireIds: [item, ...twins].filter((each) => each.id !== longest.id).map((each) => each.id),
      scope: item.scope,
      target: item.target,
      text: longest.text,
    });
  }
  return merges;
}

function capFor(scope: LearningScope, target: LearningTarget) {
  if (target === "lesson") return LEARNING_LIMITS.lessons;
  if (target === "skill") return LEARNING_LIMITS.agentSkills;
  return scope === "universal" ? LEARNING_LIMITS.universalMemories : LEARNING_LIMITS.agentMemories;
}

function overCap(items: readonly KnownItem[], scope: LearningScope, target: LearningTarget): boolean {
  return items.filter((item) => item.scope === scope && item.target === target).length >= capFor(scope, target);
}

export type ReviewTrigger = "idle" | "correction" | "verified_outcome" | "repeated_failure" | "every_turn" | "manual";

export interface ReviewGate {
  readonly trigger: ReviewTrigger;
  readonly enabled: boolean;
  readonly agentEnabled: boolean;
  readonly learnEveryTurn?: boolean;
  readonly now: number;
  readonly lastMessageAt: number;
  readonly ownerMessagesSinceReview: number;
  readonly lastReviewAt: number | null;
  readonly lastFailureAt: number | null;
  readonly reviewsToday: number;
  readonly busy: boolean;
}

type ReviewSkipReason =
  | "off"
  | "agent_off"
  | "busy"
  | "not_idle"
  | "too_few_messages"
  | "cooldown"
  | "failure_cooldown"
  | "daily_limit";

export type ReviewDecision = { readonly run: true } | { readonly run: false; readonly reason: ReviewSkipReason };

export function shouldReview(gate: ReviewGate): ReviewDecision {
  if (!gate.enabled) return { run: false, reason: "off" };
  if (!gate.agentEnabled) return { run: false, reason: "agent_off" };
  if (gate.busy) return { run: false, reason: "busy" };
  const dailyLimit = gate.learnEveryTurn ? LEARNING_LIMITS.everyTurnReviewsPerDay : LEARNING_LIMITS.reviewsPerDay;
  if (gate.reviewsToday >= dailyLimit) return { run: false, reason: "daily_limit" };
  if (gate.trigger === "manual") return { run: true };
  if (gate.lastFailureAt !== null && gate.now - gate.lastFailureAt < LEARNING_LIMITS.failureCooldownMs)
    return { run: false, reason: "failure_cooldown" };
  if (gate.learnEveryTurn && gate.trigger !== "idle") return { run: true };
  if (gate.lastReviewAt !== null && gate.now - gate.lastReviewAt < LEARNING_LIMITS.reviewCooldownMs)
    return { run: false, reason: "cooldown" };
  if (gate.trigger !== "idle") return { run: true };
  if (gate.now - gate.lastMessageAt < LEARNING_LIMITS.idleBeforeReviewMs) return { run: false, reason: "not_idle" };
  if (gate.ownerMessagesSinceReview < LEARNING_LIMITS.ownerMessagesBeforeReview)
    return { run: false, reason: "too_few_messages" };
  return { run: true };
}

const CORRECTION_START =
  /^\s*(?:no\b[,.!]?|nope\b|don'?t\b|do not\b|stop\b|wrong\b|that'?s (?:wrong|not)\b|actually\b|not like that\b|never\b|instead\b)/iu;

export function isOwnerCorrection(text: string): boolean {
  return CORRECTION_START.test(text);
}

const ACCEPTANCE =
  /^\s*(?:thanks?\b|thank you\b|perfect\b|great\b|works\b|it works\b|that works\b|good job\b|nice\b|exactly\b|looks good\b|lgtm\b|done\b|yes,? (?:that|this)\b)/iu;

export function isOwnerAcceptance(text: string): boolean {
  return ACCEPTANCE.test(text) && !isOwnerCorrection(text);
}

const EXPLICIT_REMEMBER = /\b(?:remember|memori[sz]e|keep in mind|note that|don'?t forget|make a note)\b/iu;

export function asksToRemember(text: string): boolean {
  return EXPLICIT_REMEMBER.test(text);
}

export function failureFingerprint(step: {
  readonly kind: string;
  readonly command?: string | undefined;
  readonly error?: string | undefined;
}): string {
  const tool = (step.command ?? step.kind).trim().split(/\s+/u)[0]?.slice(0, 60) ?? step.kind;
  return `${step.kind}:${tool}:${classifyFailure(step.error ?? "")}`;
}

export function repeatedFailure(times: readonly number[], now: number): boolean {
  return (
    times.filter((at) => now - at <= LEARNING_LIMITS.repeatedFailureWindowMs).length >= LEARNING_LIMITS.repeatedFailures
  );
}

export function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

const CUT_MARK_RESERVE = 64;
const SMALLEST_SHOWN_PART = 400;

export function truncateMiddle(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = Math.max(0, limit - CUT_MARK_RESERVE);
  const head = Math.ceil(room * 0.6);
  const tail = room - head;
  return `${text.slice(0, head)}\n[${text.length - room} characters cut]\n${tail > 0 ? text.slice(-tail) : ""}`;
}

export function trimToBudget<T extends { readonly text: string }>(items: readonly T[], budget: number): T[] {
  const kept: T[] = [];
  let used = 0;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item) continue;
    const room = budget - used;
    if (item.text.length <= room) {
      used += item.text.length;
      kept.unshift(item);
      continue;
    }
    const newest = kept.length === 0;
    const share = newest ? Math.floor(budget / 2) : room;
    if (share < SMALLEST_SHOWN_PART && !newest) break;
    const text = truncateMiddle(item.text, Math.max(share, Math.min(SMALLEST_SHOWN_PART, budget)));
    used += text.length;
    kept.unshift({ ...item, text });
    if (!newest) break;
  }
  return kept;
}

export const REGRESSION_RULE = {
  sampleTurns: 8,
  extraFailedTurns: 3,
  baselineWindowMs: 7 * DAY,
  judgeWithinMs: 14 * DAY,
} as const;

export type RegressionVerdict = "wait" | "kept" | "regressed" | "unjudged";

export interface RegressionSample {
  readonly before: readonly boolean[];
  readonly after: readonly boolean[];
  readonly ageMs: number;
}

export function regressionVerdict(sample: RegressionSample): RegressionVerdict {
  const size = REGRESSION_RULE.sampleTurns;
  if (sample.after.length < size) return sample.ageMs > REGRESSION_RULE.judgeWithinMs ? "unjudged" : "wait";
  if (sample.before.length < size) return "unjudged";
  const failed = (outcomes: readonly boolean[]) => outcomes.slice(0, size).filter(Boolean).length;
  const before = failed(sample.before.slice(-size));
  const after = failed(sample.after);
  return after >= before + REGRESSION_RULE.extraFailedTurns ? "regressed" : "kept";
}

const OWNER_SUBJECT = /\b(?:user|owner)(?:'s)?\b/iu;
const OWNER_TASTE =
  /\b(?:prefer(?:s|red|ence|ences)?|likes|dislikes|loves|hates|favou?rite|birthday|lives in|works (?:at|as)|is called)\b/iu;
const OWNER_SUBJECT_REACH = 60;

export function isOwnerFact(item: { readonly text: string; readonly site?: string | null | undefined }): boolean {
  if (item.site || isLessonText(item.text)) return false;
  return OWNER_SUBJECT.test(item.text.slice(0, OWNER_SUBJECT_REACH)) || OWNER_TASTE.test(item.text);
}

export function lessonText(text: string): string {
  const clean = text.trim();
  return clean.startsWith(LESSON_PREFIX) ? clean : `${LESSON_PREFIX}${clean}`;
}

export function isLessonText(text: string): boolean {
  return text.trimStart().startsWith(LESSON_PREFIX);
}

const LEARNED_NOTES_HEADING = "## Learned notes";

export function skillProposalLesson(text: string): string {
  const [first = "", ...rest] = text.split("\n");
  return (rest.join(" ").trim() || first.trim()).replace(/\s+/gu, " ").slice(0, LEARNING_LIMITS.proposalTextCharacters);
}

export function validSkillRefinement(before: string, after: string, proposal: string): boolean {
  const lesson = skillProposalLesson(proposal);
  return lesson.length > 0 && !isLockedRule(lesson) && refinedSkillInstructions(before, lesson) === after;
}

function trimBlankLines(text: string): string {
  const lines = text.split("\n");
  while (lines.length > 0 && !lines.at(-1)?.trim()) lines.pop();
  return lines.join("\n");
}

export function refinedSkillInstructions(instructions: string, lesson: string): string | null {
  const clean = lesson.trim();
  if (!clean) return null;
  const line = `- ${clean}`;
  const text = trimBlankLines(instructions);
  if (text.split("\n").some((existing) => existing.trim() === line)) return null;
  const heading = text.startsWith(LEARNED_NOTES_HEADING)
    ? 0
    : text.indexOf(`\n${LEARNED_NOTES_HEADING}\n`) + (text.includes(`\n${LEARNED_NOTES_HEADING}\n`) ? 1 : 0);
  const hasHeading = text.startsWith(`${LEARNED_NOTES_HEADING}\n`) || text.includes(`\n${LEARNED_NOTES_HEADING}\n`);
  if (!hasHeading) return `${text}\n\n${LEARNED_NOTES_HEADING}\n\n${line}\n`;
  const next = text.indexOf("\n## ", heading + LEARNED_NOTES_HEADING.length);
  if (next === -1) return `${text}\n${line}\n`;
  return `${trimBlankLines(text.slice(0, next))}\n${line}\n${text.slice(next)}\n`;
}
