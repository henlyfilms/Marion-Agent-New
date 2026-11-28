import type { ConversationMessage } from "./ipc-conversation-messages";

const FEEDBACK_REPOSITORY = "henlyfilms/Marion-Agent-New";

type BugReportPlatform = "macOS" | "Windows" | "Linux" | "Web client";

const BUG_REPORT_INSTALL_SOURCES = ["Built from source", "Other"] as const;
const BUG_REPORT_PROVIDERS = [
  "ChatGPT (Codex CLI)",
  "Claude (Claude Code)",
  "Grok",
  "OpenCode",
  "Gemini (Antigravity)",
  "Cursor",
  "Cline",
  "Pi",
  "Muse",
  "Custom agent (ACP)",
  "Not related to a provider",
] as const;
type BugReportProvider = (typeof BUG_REPORT_PROVIDERS)[number];
const BUG_REPORT_AREAS = [
  "Conversations and messages",
  "Agents and providers",
  "Routines and schedules",
  "Team and shared agents",
  "Browser",
  "Computer use",
  "Connectors and channels (Slack, Discord, Telegram, GitHub)",
  "MCP apps",
  "Skills",
  "Memory",
  "Files and attachments",
  "Remote servers and remote desktop",
  "Phone app and pairing",
  "Voice",
  "Updates and installation",
  "Sign-in and account",
  "Other",
] as const;
const BUG_REPORT_SEVERITIES = [
  "Crash or the app does not start",
  "Data loss",
  "Blocked, with no workaround",
  "Works, but incorrectly or slowly",
  "Visual or text problem",
] as const;
const BUG_REPORT_FREQUENCIES = ["Every time", "Sometimes", "One time only"] as const;
const BUG_REPORT_REGRESSIONS = ["Yes", "No", "I do not know"] as const;
type BugReportArea = (typeof BUG_REPORT_AREAS)[number];
type BugReportSeverity = (typeof BUG_REPORT_SEVERITIES)[number];
type BugReportFrequency = (typeof BUG_REPORT_FREQUENCIES)[number];
type BugReportRegression = (typeof BUG_REPORT_REGRESSIONS)[number];

const FEATURE_REQUEST_TYPES = [
  "Small improvement to an existing feature",
  "New provider",
  "New MCP app or connector",
  "New feature",
  "Change to existing behavior",
] as const;
type FeatureRequestType = (typeof FEATURE_REQUEST_TYPES)[number];

const FEEDBACK_HOSTS = ["Desktop app", "Server", "Hosted server"] as const;
type FeedbackHost = (typeof FEEDBACK_HOSTS)[number];
const FEEDBACK_SURFACES = ["Desktop app", "Web app", "Phone app"] as const;
type FeedbackSurface = (typeof FEEDBACK_SURFACES)[number];
const FEEDBACK_FINDERS = ["user", "agent"] as const;
type FeedbackFinder = (typeof FEEDBACK_FINDERS)[number];

const FEEDBACK_PHONE_PLATFORMS = ["iOS", "Android"] as const;
type FeedbackPhonePlatform = (typeof FEEDBACK_PHONE_PLATFORMS)[number];

export interface FeedbackPhone {
  readonly platform: FeedbackPhonePlatform;
  readonly appVersion: string;
  readonly system: string;
  readonly network: string;
  readonly log: string;
}

interface SentFacts {
  readonly title: string;
  readonly platform: BugReportPlatform;
  readonly installSource: (typeof BUG_REPORT_INSTALL_SOURCES)[number];
  readonly version: string;
  readonly os: string;
  readonly provider: BugReportProvider;
  readonly providerVersion: string;
  readonly model: string;
  readonly effort: string;
  readonly host: FeedbackHost | null;
  readonly surface: FeedbackSurface | null;
  readonly foundBy: FeedbackFinder;
  readonly recentErrors: string;
  readonly sameAs: number | null;
}

export interface BugReport extends SentFacts {
  readonly kind: "bug";
  readonly area: BugReportArea | null;
  readonly severity: BugReportSeverity | null;
  readonly frequency: BugReportFrequency | null;
  readonly regression: BugReportRegression | null;
  readonly description: string;
  readonly reproduction: string;
  readonly phone: FeedbackPhone | null;
}

export interface FeatureRequest extends SentFacts {
  readonly kind: "idea";
  readonly type: FeatureRequestType | null;
  readonly proposal: string;
  readonly problem: string;
}

export type Feedback = BugReport | FeatureRequest;

export interface SimilarFeedbackIssue {
  readonly number: number;
  readonly title: string;
  readonly url: string;
  readonly summary: string;
}

export function feedbackPreview(
  feedback: Feedback,
  notes: { recentErrors: string; sameAs: (issue: number) => string },
): string {
  const parts =
    feedback.kind === "bug"
      ? [feedback.title, feedback.description, feedback.reproduction]
      : [feedback.title, feedback.proposal, feedback.problem];
  if (feedback.recentErrors.trim()) parts.push(notes.recentErrors, feedback.recentErrors.trim());
  if (feedback.sameAs !== null) parts.push(notes.sameAs(feedback.sameAs));
  return parts.filter((part) => part.trim()).join("\n\n");
}

const FEEDBACK_SENT_ITEM_TYPE_PREFIX = "feedback-sent:";
const FEEDBACK_WITHDRAWN_ITEM_TYPE_PREFIX = "feedback-withdrawn:";

interface FeedbackIssue {
  readonly number: number;
  readonly url: string;
}

export interface FeedbackCardIssue extends FeedbackIssue {
  readonly withdrawn: boolean;
}

function feedbackItemType(prefix: string, number: number): string {
  if (!Number.isSafeInteger(number) || number < 1) throw new Error("A valid issue number is required.");
  return `${prefix}${number}`;
}

export function feedbackSentItemType(number: number): string {
  return feedbackItemType(FEEDBACK_SENT_ITEM_TYPE_PREFIX, number);
}

export function feedbackWithdrawnItemType(number: number): string {
  return feedbackItemType(FEEDBACK_WITHDRAWN_ITEM_TYPE_PREFIX, number);
}

export function feedbackSentIssue(message: ConversationMessage): FeedbackCardIssue | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  const itemType = message.itemType ?? "";
  const withdrawn = itemType.startsWith(FEEDBACK_WITHDRAWN_ITEM_TYPE_PREFIX);
  if (!withdrawn && !itemType.startsWith(FEEDBACK_SENT_ITEM_TYPE_PREFIX)) return null;
  const digits = itemType.slice(
    (withdrawn ? FEEDBACK_WITHDRAWN_ITEM_TYPE_PREFIX : FEEDBACK_SENT_ITEM_TYPE_PREFIX).length,
  );
  if (!/^[1-9][0-9]{0,15}$/u.test(digits)) return null;
  const number = Number(digits);
  if (!Number.isSafeInteger(number)) return null;
  return { number, url: `https://github.com/${FEEDBACK_REPOSITORY}/issues/${number}`, withdrawn };
}
