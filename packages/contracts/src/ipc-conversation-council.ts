import { isBoundedString, isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isOneOf } from "./runtime-values";

export const COUNCIL_PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type CouncilProvider = (typeof COUNCIL_PROVIDERS)[number];

const COUNCIL_MEMBER_STATUSES = ["answering", "answered", "reviewing", "done", "failed"] as const;
type CouncilMemberStatus = (typeof COUNCIL_MEMBER_STATUSES)[number];

const COUNCIL_AGREEMENTS = ["unanimous", "majority", "split", "single"] as const;
export type CouncilAgreement = (typeof COUNCIL_AGREEMENTS)[number];

export interface ConversationCouncilMember {
  provider: CouncilProvider;
  model: string | null;
  status: CouncilMemberStatus;
  answer: string | null;
  vote: CouncilProvider | null;
  supports: CouncilProvider[];
  objection: string | null;
  error: string | null;
}

export interface ConversationCouncil {
  members: ConversationCouncilMember[];
  agreement: CouncilAgreement | null;
  choice: CouncilProvider | null;
}

export const COUNCIL_ANSWER_LIMIT = 6_000;
export const COUNCIL_NOTE_LIMIT = 1_000;
const COUNCIL_MODEL_LIMIT = 120;

function isCouncilMember(value: unknown): value is ConversationCouncilMember {
  return (
    isDynamicRecord(value) &&
    isOneOf(COUNCIL_PROVIDERS, value.provider) &&
    isNullableBoundedString(value.model, COUNCIL_MODEL_LIMIT) &&
    isOneOf(COUNCIL_MEMBER_STATUSES, value.status) &&
    (value.answer === null || isBoundedString(value.answer, COUNCIL_ANSWER_LIMIT)) &&
    (value.vote === null || isOneOf(COUNCIL_PROVIDERS, value.vote)) &&
    Array.isArray(value.supports) &&
    value.supports.length <= COUNCIL_PROVIDERS.length &&
    value.supports.every((provider) => isOneOf(COUNCIL_PROVIDERS, provider)) &&
    isNullableBoundedString(value.objection, COUNCIL_NOTE_LIMIT) &&
    isNullableBoundedString(value.error, COUNCIL_NOTE_LIMIT)
  );
}

export function isConversationCouncil(value: unknown): value is ConversationCouncil {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.members) &&
    value.members.length > 0 &&
    value.members.length <= COUNCIL_PROVIDERS.length &&
    value.members.every(isCouncilMember) &&
    (value.agreement === null || isOneOf(COUNCIL_AGREEMENTS, value.agreement)) &&
    (value.choice === null || isOneOf(COUNCIL_PROVIDERS, value.choice))
  );
}
