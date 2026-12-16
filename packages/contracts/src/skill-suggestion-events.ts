import { isBoundedString } from "./ipc-bounded-values";
import type { ConversationMessage } from "./ipc-conversation-messages";
import { isDynamicRecord } from "./runtime-values";

const SKILL_SUGGESTION_ITEM_TYPE_PREFIX = "skill-suggestion:";

const SKILL_SUGGESTION_NAME_CHARACTERS = 200;

const LOCAL_SKILL_ID = /^local-skill-[\da-f-]{36}$/u;

export interface ConversationSkillSuggestion {
  name: string;
}

export interface SkillSuggestionEvent {
  skillName: string;
  question: string;
}

export function isLocalLibrarySkill(skillId: string): boolean {
  return LOCAL_SKILL_ID.test(skillId);
}

export function isConversationSkillSuggestion(value: unknown): value is ConversationSkillSuggestion {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.name, SKILL_SUGGESTION_NAME_CHARACTERS) &&
    value.name.trim().length > 0
  );
}

function isSkillSuggestionItemType(itemType: string | undefined): boolean {
  if (!itemType?.startsWith(SKILL_SUGGESTION_ITEM_TYPE_PREFIX)) return false;
  const target = itemType.slice(SKILL_SUGGESTION_ITEM_TYPE_PREFIX.length);
  return target === "create" || (target.startsWith("update:") && isLocalLibrarySkill(target.slice("update:".length)));
}

export function skillSuggestionEvent(message: ConversationMessage): SkillSuggestionEvent | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  if (!isSkillSuggestionItemType(message.itemType)) return null;
  const skillName = message.skillSuggestion?.name.trim();
  const question = message.text.trim();
  return skillName && question ? { skillName, question } : null;
}
