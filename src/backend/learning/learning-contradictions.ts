import { normalizedWords } from "./learning-rules";

type Claim =
  | { readonly kind: "rule"; readonly positive: boolean; readonly subject: readonly string[] }
  | { readonly kind: "value"; readonly key: readonly string[]; readonly value: readonly string[] };

export type ContradictionMethod = "rule" | "meaning";

export interface AgentSettingFacts {
  readonly model: string | null;
  readonly effort: string | null;
}

const SENTENCE_BREAK = /[.;!?\n]+/u;
const NEGATIVE =
  /(?:^|\b)(?:never|do not|don't|dont|must not|mustn't|should not|shouldn't|avoid|stop using|no longer)\s+(.+)$/iu;
const POSITIVE = /(?:^|\b)(?:always|must|should|prefer(?:s)? to|prefers?|please)\s+(.+)$/iu;
const IMPERATIVE = /^(?:use|run|write|reply|answer|keep|put|send|call|save|add|start|open)\s+(.+)$/iu;
const LIGHT_VERBS = new Set([
  "use",
  "us",
  "do",
  "be",
  "have",
  "make",
  "get",
  "it",
  "this",
  "that",
  "them",
  "your",
  "you",
]);
const VALUE_CLAIM = /^(.{2,60}?)\s+(?:is|are)\s+(.+)$/iu;
const SINGLE_VALUE_KEY =
  /^(?:the|my|our|your|[\p{L}]+'s)\s|\b(?:default|preferred|favou?rite|main|primary|current|home)\b/iu;
const OWNER_NAMES = new Set(["henly", "owner", "user", "i", "me"]);
const MODEL_SETTING =
  /\b(?:your|my|the|default|main)\s+(?:chat\s+)?model\s+(?:is|should be|=|must be)\s+([a-z0-9][a-z0-9._:/-]*)/iu;
const EFFORT_SETTING =
  /\b(?:your|my|the|default|reasoning|chat)\s+effort\s+(?:is|should be|=|must be)\s+(low|medium|high|xhigh|max)\b/iu;
const SUBJECT_WORDS = 8;

function sentences(text: string): string[] {
  return text
    .replace(/^Lesson:\s*/iu, "")
    .split(SENTENCE_BREAK)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .slice(0, 200);
}

function subjectOf(rest: string): string[] {
  return [...new Set(normalizedWords(rest).filter((word) => word.length > 1 && !LIGHT_VERBS.has(word)))].slice(
    0,
    SUBJECT_WORDS,
  );
}

function ruleClaim(sentence: string): Claim | null {
  const negative = NEGATIVE.exec(sentence);
  const positive = POSITIVE.exec(sentence);
  if (negative && /\balways\b/iu.test(sentence)) return null;
  const match = negative ?? positive ?? IMPERATIVE.exec(sentence);
  const rest = match?.[1];
  if (!rest) return null;
  const subject = subjectOf(negative || positive ? rest : sentence);
  return subject.length > 0 ? { kind: "rule", positive: negative === null, subject } : null;
}

function valueClaim(sentence: string): Claim | null {
  const match = VALUE_CLAIM.exec(sentence);
  const rawKey = match?.[1];
  const rawValue = match?.[2];
  if (!rawKey || !rawValue || !SINGLE_VALUE_KEY.test(rawKey)) return null;
  if (/^(?:not|no|never|also|one of|among|a |an )/iu.test(rawValue.trim())) return null;
  const key = [...new Set(normalizedWords(rawKey).filter((word) => word.length > 1 && !OWNER_NAMES.has(word)))];
  const value = normalizedWords(rawValue).filter((word) => word.length > 1);
  if (key.length === 0 || key.length > 5 || value.length === 0) return null;
  return { kind: "value", key, value };
}

function claimsOf(text: string): Claim[] {
  return sentences(text).flatMap((sentence) => {
    const rule = ruleClaim(sentence);
    if (rule) return [rule];
    const value = valueClaim(sentence);
    return value ? [value] : [];
  });
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((word) => right.includes(word));
}

function contains(outer: readonly string[], inner: readonly string[]): boolean {
  return inner.every((word) => outer.includes(word));
}

function sameSubject(left: readonly string[], right: readonly string[]): boolean {
  const [small, large] = left.length <= right.length ? [left, right] : [right, left];
  return small.length > 0 && contains(large, small) && large.length - small.length <= 1;
}

function claimsConflict(left: Claim, right: Claim): boolean {
  if (left.kind === "rule" && right.kind === "rule")
    return left.positive !== right.positive && sameSubject(left.subject, right.subject);
  if (left.kind === "value" && right.kind === "value")
    return sameSet(left.key, right.key) && !contains(left.value, right.value) && !contains(right.value, left.value);
  return false;
}

export function textsContradict(left: string, right: string): boolean {
  const leftClaims = claimsOf(left);
  if (leftClaims.length === 0) return false;
  const rightClaims = claimsOf(right);
  return leftClaims.some((claim) => rightClaims.some((other) => claimsConflict(claim, other)));
}

export function oppositeRules(left: string, right: string): boolean {
  const leftRules = claimsOf(left).filter((claim) => claim.kind === "rule");
  const rightRules = claimsOf(right).filter((claim) => claim.kind === "rule");
  return leftRules.some((claim) =>
    rightRules.some(
      (other) =>
        claim.kind === "rule" &&
        other.kind === "rule" &&
        claim.positive !== other.positive &&
        claim.subject.some((word) => other.subject.includes(word)),
    ),
  );
}

function sameModel(stated: string, actual: string): boolean {
  const left = stated.toLocaleLowerCase("en-US").replace(/[.,]+$/u, "");
  const right = actual.toLocaleLowerCase("en-US");
  return left === right || right.endsWith(`/${left}`) || left.endsWith(`/${right}`);
}

export function settingConflict(text: string, facts: AgentSettingFacts): "model" | "effort" | null {
  const model = MODEL_SETTING.exec(text)?.[1];
  if (model && facts.model && /\d/u.test(model) && !sameModel(model, facts.model)) return "model";
  const effort = EFFORT_SETTING.exec(text)?.[1];
  if (effort && facts.effort && effort.toLocaleLowerCase("en-US") !== facts.effort.toLocaleLowerCase("en-US"))
    return "effort";
  return null;
}
