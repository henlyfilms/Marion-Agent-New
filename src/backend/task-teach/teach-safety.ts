import {
  isTaskTeachWaivable,
  type TaskTeachApproval,
  type TaskTeachStep,
  type TaskTeachTarget,
} from "@marion/contracts/ipc";

export type TaskTeachActStep = Extract<TaskTeachStep, { kind: "click" | "type" | "select" | "check" }>;

export interface TaskTeachLive {
  role?: string;
  name?: string;
  text?: string;
  testId?: string;
  id?: string;
  kind?: "text" | "select" | "check" | "other";
  secure?: boolean;
  submitControl?: boolean;
  app?: string;
  window?: string;
  fingerprint?: string;
}

export type TaskTeachIdentity = "same" | "drift" | "unsafe";

export type TaskTeachApprovals = ReadonlyMap<string, ReadonlySet<TaskTeachApproval>>;

const FINGERPRINT_DISTANCE = 10;

const APPROVAL_WORDS: ReadonlyArray<readonly [RegExp, TaskTeachApproval]> = [
  [
    /\b(?:pay|buy|purchase|checkout|check out|place order|order now|donate|subscribe|transfer|book now|kaufen|bezahlen|acheter|payer|comprar|pagar|acquista|paga)\b/iu,
    "spending",
  ],
  [
    /\b(?:delete|remove|erase|trash|destroy|discard|cancel (?:account|subscription|order)|löschen|entfernen|supprimer|eliminar|borrar|elimina|cancella)\b/iu,
    "deletion",
  ],
  [/\b(?:publish|post|tweet|deploy|go live|upload|veröffentlichen|publier|publicar|pubblica)\b/iu, "publishing"],
  [
    /\b(?:send|reply|forward|invite|share|message|senden|antworten|envoyer|répondre|enviar|responder|invia)\b/iu,
    "external-send",
  ],
  [/\b(?:submit|confirm|apply|sign|accept|agree|approve|finish|complete|bestätigen|confirmer|confirmar)\b/iu, "submit"],
];

const ACT_KINDS: Readonly<Record<TaskTeachActStep["kind"], TaskTeachLive["kind"]>> = {
  click: undefined,
  type: "text",
  select: "select",
  check: "check",
};

function normalized(value: string | undefined): string {
  return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function roleName(value: string | undefined): string {
  return normalized(value).replace(/^ax/u, "");
}

export function teachWordsApproval(label: string): TaskTeachApproval | null {
  if (!label.trim()) return null;
  for (const [pattern, approval] of APPROVAL_WORDS) if (pattern.test(label)) return approval;
  return null;
}

export function teachClickApproval(
  target: Pick<TaskTeachTarget, "name" | "text">,
  submitControl: boolean,
  field = false,
): TaskTeachApproval | null {
  const label = [target.name, target.text].filter(Boolean).join(" ");
  const words = teachWordsApproval(label);
  if (words) return words;
  if (submitControl) return "submit";
  return label.trim() || field ? null : "unnamed";
}

export function teachKeyApproval(key: string, submits: boolean | null): TaskTeachApproval | null {
  const parts = key.split("+");
  const base = parts.at(-1) ?? key;
  const modified = parts.length > 1;
  if (base === "Enter" || base === "Return") {
    if (modified || submits === true) return "submit";
    return submits === null ? "unnamed" : null;
  }
  if (base === "Delete" || base === "Backspace" || base === "ForwardDelete") return "deletion";
  return null;
}

function fingerprintDistance(left: string, right: string): number {
  let distance = 0;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const bits = Number.parseInt(left[index] ?? "0", 16) ^ Number.parseInt(right[index] ?? "0", 16);
    distance += [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4][bits] ?? 4;
  }
  return distance;
}

export function teachIdentity(step: TaskTeachActStep, live: TaskTeachLive, secret: boolean): TaskTeachIdentity {
  const target = step.target;
  if (step.kind === "type" && live.secure === true && !secret) return "unsafe";
  if (target.fingerprint !== undefined) {
    if (!live.fingerprint || fingerprintDistance(target.fingerprint, live.fingerprint) > FINGERPRINT_DISTANCE)
      return "drift";
    if (target.window && normalized(target.window) !== normalized(live.window)) return "drift";
    return "same";
  }
  if (target.app && normalized(target.app) !== normalized(live.app)) return "drift";
  if (target.window && live.window !== undefined && normalized(target.window) !== normalized(live.window))
    return "drift";
  const kind = ACT_KINDS[step.kind];
  if (kind && live.kind !== kind) return "drift";
  if (target.role && live.role && roleName(target.role) !== roleName(live.role)) return "drift";
  const recorded = target.name ?? target.text;
  if (recorded) {
    const wanted = normalized(recorded);
    return [live.name, live.text].some((entry) => entry !== undefined && normalized(entry) === wanted)
      ? "same"
      : "drift";
  }
  if (target.testId) return live.testId === target.testId ? "same" : "drift";
  if (target.id) return live.id === target.id ? "same" : "drift";
  return "drift";
}

function waived(step: TaskTeachStep, approval: TaskTeachApproval): boolean {
  if (!isTaskTeachWaivable(approval)) return false;
  return (step.kind === "click" || step.kind === "key") && (step.waived ?? []).includes(approval);
}

export function teachRecordedApprovals(step: TaskTeachStep): TaskTeachApproval[] {
  if (step.kind !== "click" && step.kind !== "key") return [];
  return step.approval && !waived(step, step.approval) ? [step.approval] : [];
}

export function teachRequiredApprovals(
  step: TaskTeachStep,
  live: { target?: TaskTeachLive; submits?: boolean | null } | null,
): TaskTeachApproval[] {
  const needed = new Set(teachRecordedApprovals(step));
  if (step.kind === "click" && live?.target) {
    const field = live.target.kind !== undefined && live.target.kind !== "other";
    const found = teachClickApproval(live.target, live.target.submitControl === true, field);
    if (found && !waived(step, found)) needed.add(found);
  }
  if (step.kind === "key" && live && live.submits !== undefined) {
    const found = teachKeyApproval(step.key, live.submits);
    if (found && !waived(step, found)) needed.add(found);
  }
  return [...needed];
}

export function teachMissingApprovals(
  step: TaskTeachStep,
  needed: readonly TaskTeachApproval[],
  approved: TaskTeachApprovals,
): TaskTeachApproval[] {
  const given = approved.get(step.id);
  return needed.filter((approval) => !given?.has(approval));
}

export function teachKeepLockedApprovals(step: TaskTeachStep): TaskTeachStep {
  if (step.kind === "click") {
    const words = teachWordsApproval([step.target.name, step.target.text].filter(Boolean).join(" "));
    return words && !isTaskTeachWaivable(words) && step.approval !== words ? { ...step, approval: words } : step;
  }
  if (step.kind === "key") {
    const key = teachKeyApproval(step.key, false);
    return key && !isTaskTeachWaivable(key) && step.approval !== key ? { ...step, approval: key } : step;
  }
  return step;
}
