import { sourceText } from "@marion/i18n/source";
import { isPlanLimitDiagnostic, isUsageLimitDiagnostic } from "../backend/agent/provider-diagnostics";

export type ClaudeCliFailureKind = "discovery" | "session-missing" | "policy" | "auth" | "other";

const DISCOVERY_CODES = new Set(["ENOENT", "EACCES", "ENOEXEC", "ENOTDIR", "EPERM"]);
const DISCOVERY_EXIT_CODES = new Set([126, 127]);

const DISCOVERY =
  /\bspawn\s+\S+\s+(?:ENOENT|EACCES|ENOEXEC|ENOTDIR|EPERM)\b|\bcommand not found\b|\benv:\s*\S*(?:node|bun)\S*:\s*No such file or directory\b|\bcannot execute\b|\bbad interpreter\b|\bexec format error\b/iu;
const SESSION_MISSING =
  /\bno conversation found\b|\b(?:session|conversation)(?: id)? \S* ?(?:was )?not found\b|\bcould not (?:find|resume) (?:the )?(?:session|conversation)\b/iu;
const POLICY =
  /\b(?:organization|org)\b.{0,80}\b(?:polic(?:y|ies)|disabled|does not allow|doesn't allow|not (?:allowed|enabled|permitted))\b|\b(?:disabled|blocked|not (?:allowed|enabled|permitted)) by (?:your |the )?(?:organization|org|admin(?:istrator)?|policy)\b|\b(?:remote|cloud) sessions? (?:are |is )?(?:not (?:available|enabled|allowed)|disabled)\b|\bdoes not have access to (?:the |this )?(?:repo|repository)\b|\bgithub app\b.{0,40}\bnot installed\b|\b(?:HTTP|status(?:\s+code)?)\W{0,3}403\b|\bforbidden\b|\bpermission_error\b/iu;
const AUTH =
  /\binvalid api key\b|\bplease run \/login\b|\bnot (?:logged|signed) in\b|\blog ?in again\b|\bsign ?in again\b|\bauthentication[_ ]error\b|\bunauthori[sz]ed\b|\b(?:HTTP|status(?:\s+code)?)\W{0,3}401\b|\b(?:oauth )?token (?:has )?expired\b|\bcredentials? (?:are |is )?(?:missing|invalid|expired)\b/iu;

export interface ClaudeCliFailureInput {
  text: string;
  code?: string | null | undefined;
  exitCode?: number | null | undefined;
}

export function classifyClaudeCliFailure({ text, code, exitCode }: ClaudeCliFailureInput): ClaudeCliFailureKind {
  if ((code && DISCOVERY_CODES.has(code)) || (exitCode != null && DISCOVERY_EXIT_CODES.has(exitCode)))
    return "discovery";
  if (DISCOVERY.test(text)) return "discovery";
  if (SESSION_MISSING.test(text)) return "session-missing";
  if (isUsageLimitDiagnostic(text) || isPlanLimitDiagnostic(text)) return "other";
  if (POLICY.test(text)) return "policy";
  if (AUTH.test(text)) return "auth";
  return "other";
}

function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "string" ? error.code : null;
}

export function classifyClaudeSpawnError(error: Error): ClaudeCliFailureKind {
  return classifyClaudeCliFailure({ text: error.message, code: errorCode(error) });
}

const DETAIL_LIMIT = 120;

function detailOf(text: string): string {
  const line = text
    .split(/\r\n|\r|\n/u)
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  return (line ?? text.trim()).slice(0, DETAIL_LIMIT);
}

export function claudeCliFailureText(kind: ClaudeCliFailureKind, raw: string, program = "claude"): string {
  const detail = detailOf(raw);
  switch (kind) {
    case "discovery":
      return sourceText("error.agent.claudeCliNotStarted", { program, detail });
    case "session-missing":
      return sourceText("error.agent.claudeSessionUnavailable");
    case "policy":
      return sourceText("error.agent.claudePolicyBlocked", { detail });
    case "auth":
      return sourceText("error.agent.claudeSignInNeeded", { detail });
    case "other":
      return raw;
  }
}
