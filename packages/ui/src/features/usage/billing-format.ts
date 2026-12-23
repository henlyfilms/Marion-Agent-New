import type {
  BillingAddPaymentsInput,
  BillingApiProvider,
  BillingBalanceInput,
  BillingEditPaymentInput,
  BillingKeyInput,
  BillingPlanInput,
  BillingPlanProvider,
  BillingService,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import type { TextValue } from "../../text";

export const billingServiceLabels = {
  claude: "billing.service.claude",
  chatgpt: "billing.service.chatgpt",
  google: "billing.service.google",
  "claude-api": "billing.service.claudeApi",
  "openai-api": "billing.service.openaiApi",
  "gemini-api": "billing.service.geminiApi",
  colab: "billing.service.colab",
  modal: "billing.service.modal",
  other: "billing.service.other",
} as const satisfies Record<BillingService, AppTextKey>;

export type BillingAccount = BillingPlanProvider;

export const BILLING_ACCOUNT_SERVICES = {
  claude: ["claude", "claude-api"],
  chatgpt: ["chatgpt", "openai-api"],
  google: ["google", "gemini-api"],
} as const satisfies Record<BillingAccount, readonly BillingService[]>;

export const MARION_LIFE_URL = "https://marionberry.app";

export const BILLING_PROVIDER_MARKS = {
  claude: "claude",
  chatgpt: "codex",
  google: "antigravity",
  "claude-api": "claude",
  "openai-api": "codex",
  "gemini-api": "antigravity",
} as const;

export const BILLING_BALANCE_PAGES = {
  "claude-api": "https://platform.claude.com/settings/billing",
  "openai-api": "https://platform.openai.com/settings/organization/billing/overview",
  "gemini-api": "https://aistudio.google.com/billing",
} as const satisfies Record<BillingApiProvider, string>;

export interface BillingActions {
  savePlan: (input: BillingPlanInput) => Promise<void>;
  addPayments: (input: BillingAddPaymentsInput) => Promise<void>;
  editPayment: (input: BillingEditPaymentInput) => Promise<void>;
  removePayment: (id: string) => Promise<void>;
  ignoreMail: (id: string) => Promise<void>;
  saveKey: (input: BillingKeyInput) => Promise<void>;
  saveBalance: (input: BillingBalanceInput) => Promise<void>;
  setAgent: (agentId: string, enabled: boolean) => Promise<void>;
  refresh: () => Promise<void>;
}

export interface BillingLinks {
  openUrl: (url: string) => void;
  openGmail?: (() => void) | undefined;
  openProviders?: (() => void) | undefined;
  openLifeSettings?: (() => void) | undefined;
}

export interface BillingAgent {
  id: string;
  name: string;
}

export function billingDate(day: string, text: Pick<TextValue, "format">): string {
  return text.format.date(new Date(`${day}T12:00:00`), { month: "short", day: "numeric", year: "numeric" });
}

function localDay(at: Date): string {
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

export function currentBillingDay(known: string): string {
  const day = localDay(new Date());
  return day > known ? day : known;
}

export function oldBillingRead(readAt: string | null, today: string): string | null {
  const day = readAt === null ? today : localDay(new Date(readAt));
  return day < today ? day : null;
}
