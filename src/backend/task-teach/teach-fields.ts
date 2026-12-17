import type { TaskTeachFieldType, TaskTeachParameter, TaskTeachTarget } from "@marion/contracts/ipc";
import { redactText } from "@marion/logging";
import { stepText } from "../user-browsing-log";

export interface TaskTeachFieldInfo {
  role?: string | undefined;
  label?: string | undefined;
  fieldName?: string | undefined;
  placeholder?: string | undefined;
  inputType?: string | undefined;
  autocomplete?: string | undefined;
}

const TEACH_TEXT_CHARACTERS = 120;
const PATH_CHARACTERS = 300;
const PARAMETER_CHARACTERS = 40;
const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z-]+)(?:\s|$)/u;
const SECRET_WORDS =
  /pass(?:word|code|phrase)?|passwort|pwd|otp|one[-_ ]?time|2fa|mfa|totp|verification[-_ ]?code|security[-_ ]?code|auth[-_ ]?code|(?:^|[^a-z])pin(?:[^a-z]|$)|cvc|cvv|csc|card[-_ ]?(?:number|no|num)|cc[-_]?(?:num|number)|iban|routing|account[-_ ]?number|ssn|social[-_ ]?security|tax[-_ ]?id|secret|token|api[-_ ]?key|private[-_ ]?key/iu;
const EMAIL = /[^\s@/?#]+@[^\s@/?#]+\.[^\s@/?#]+/gu;
const HAS_EMAIL = /[^\s@/?#]+@[^\s@/?#]+\.[^\s@/?#]+/u;

export function scrubTeachText(text: string, limit = TEACH_TEXT_CHARACTERS): string {
  return stepText(redactText(text).replace(EMAIL, "[email]"), limit);
}

export function isSecretField(info: TaskTeachFieldInfo): boolean {
  if ((info.inputType ?? "").toLowerCase() === "password") return true;
  if (SECRET_AUTOCOMPLETE.test((info.autocomplete ?? "").toLowerCase())) return true;
  return [info.label, info.fieldName, info.placeholder].some(
    (value) => value !== undefined && SECRET_WORDS.test(value),
  );
}

export function teachFieldType(info: TaskTeachFieldInfo): TaskTeachFieldType {
  if (isSecretField(info)) return "secret";
  const type = (info.inputType ?? "").toLowerCase();
  const hint = `${info.autocomplete ?? ""} ${info.fieldName ?? ""} ${info.label ?? ""}`.toLowerCase();
  if (type === "email" || /e-?mail/u.test(hint)) return "email";
  if (type === "tel" || /(?:^|\s)tel|phone/u.test(hint)) return "phone";
  if (type === "number" || type === "range") return "number";
  if (type === "date" || type === "datetime-local" || type === "month" || type === "week" || type === "time")
    return "date";
  if (type === "url") return "url";
  return "text";
}

function snakeName(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/gu, "")
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^[^a-z]+|_+$/gu, "")
    .slice(0, PARAMETER_CHARACTERS - 3)
    .replace(/_+$/u, "");
}

export function teachFieldLabel(info: TaskTeachFieldInfo, fallback: string): string {
  const source = [info.label, info.placeholder, info.fieldName].find((value) => value?.trim());
  const label = source ? scrubTeachText(source, 60) : "";
  return label || fallback;
}

export function teachParameter(
  info: TaskTeachFieldInfo,
  taken: ReadonlySet<string>,
  fallback: string,
): TaskTeachParameter {
  const label = teachFieldLabel(info, fallback);
  const base = snakeName(label) || snakeName(info.fieldName ?? "") || "text";
  let name = base;
  for (let number = 2; taken.has(name); number += 1) name = `${base}_${number}`;
  return { name, label, type: teachFieldType(info) };
}

function isCodeSegment(segment: string): boolean {
  if (segment.includes("@") || segment.length >= 32) return true;
  if (!/\d/u.test(segment)) return false;
  return (
    /^[0-9a-f-]{8,}$/iu.test(segment) || (segment.length >= 16 && /[a-z]/iu.test(segment) && !/[-.]/u.test(segment))
  );
}

export function teachUrl(url: string): { url: string; path: string } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) return null;
  const path = parsed.pathname
    .split("/")
    .map((segment) => {
      let decoded = segment;
      try {
        decoded = decodeURIComponent(segment);
      } catch {}
      return isCodeSegment(decoded) ? ":id" : segment;
    })
    .join("/")
    .slice(0, PATH_CHARACTERS);
  return { url: `${parsed.origin}${path}`, path };
}

export function teachPathMatches(pattern: string, path: string): boolean {
  const want = pattern.split("/");
  const have = path.split("/");
  return want.length === have.length && want.every((segment, index) => segment === ":id" || segment === have[index]);
}

export function scrubTeachTarget(target: TaskTeachTarget): TaskTeachTarget {
  const scrubbed: TaskTeachTarget = { ...target };
  for (const key of ["name", "text", "app", "window"] as const) {
    const value = scrubbed[key];
    if (value === undefined) continue;
    const clean = scrubTeachText(value);
    if (clean && clean === value) continue;
    if (clean && !clean.includes("[")) scrubbed[key] = clean;
    else delete scrubbed[key];
  }
  for (const key of ["css", "id", "testId"] as const) {
    const value = scrubbed[key];
    if (value !== undefined && (HAS_EMAIL.test(value) || redactText(value) !== value)) delete scrubbed[key];
  }
  return scrubbed;
}
