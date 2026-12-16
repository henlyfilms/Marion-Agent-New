export const SKILL_CATEGORIES = [
  "productivity",
  "documents",
  "design",
  "research",
  "data-analytics",
  "automation",
  "coding",
  "other",
] as const;

export type SkillCategory = (typeof SKILL_CATEGORIES)[number];

type InstalledSkillState = "installed" | "update-available" | "modified" | "needs-repair";

export interface MarketplaceSkillSummary {
  creatorAvatarUrl?: string | null;
  id: string;
  slug: string;
  name: string;
  description: string;
  category: SkillCategory;
  creatorName: string;
  version: number;
  installs: number;
  featured: boolean;
  verified?: boolean;
  iconUrl: string | null;
  updatedAt: string;
}

export interface MarketplaceSkillDetail extends MarketplaceSkillSummary {
  versionId: string;
  bundleSha256: string;
  files: string[];
  instructions: string;
  examplePrompt?: string;
  cardUrl?: string | null;
}

export interface SkillPackagePreview {
  draftId: string;
  name: string;
  description: string;
  slug: string;
  files: string[];
  size: number;
}

export const INSTALLED_SKILL_ORIGINS = ["marketplace", "managed", "local", "workspace"] as const;

export const HOME_SKILL_ID_PREFIX = "home:";

function isHomeSkillId(skillId: string): boolean {
  return skillId.startsWith(HOME_SKILL_ID_PREFIX);
}
type InstalledSkillOrigin = (typeof INSTALLED_SKILL_ORIGINS)[number];

export const SKILL_CREATION_REQUEST =
  "Help me create a new local skill. Use the skill-creation guide. Ask me what workflow it should support before you create it.";

export const SKILL_DESCRIPTION_MAX_LENGTH = 1024;

export interface InstalledSkill {
  skillId: string;
  slug: string;
  name: string;
  installedVersion: number;
  availableVersion: number;
  state: InstalledSkillState;
  enabled?: boolean;
  origin?: InstalledSkillOrigin;
  description?: string;
  location?: string;
  problem?: string;
}

export function isBuiltInSkill(skill: InstalledSkill): boolean {
  return skill.origin === "managed";
}

export function isFolderSkill(skill: InstalledSkill): boolean {
  return skill.origin === "workspace";
}

export function isSkillEnabled(skill: InstalledSkill): boolean {
  return skill.enabled !== false;
}

export function isRemovableSkill(skill: InstalledSkill): boolean {
  return !isBuiltInSkill(skill) && !isFolderSkill(skill) && !isHomeSkillId(skill.skillId);
}

function isUserAssignedSkill(skill: InstalledSkill): boolean {
  return !isBuiltInSkill(skill) && !isHomeSkillId(skill.skillId);
}

export function userAssignedSkills(skills: readonly InstalledSkill[]): InstalledSkill[] {
  return skills.filter(isUserAssignedSkill).sort((left, right) => left.name.localeCompare(right.name));
}

export function assignedSkillCount(skills: readonly InstalledSkill[]): number {
  return skills.filter((skill) => !isBuiltInSkill(skill) && !isFolderSkill(skill)).length;
}

export interface InstallSkillInput {
  agentId: string;
  skillId: string;
  versionId?: string;
  replaceModified?: boolean;
}

export interface UninstallSkillInput {
  agentId: string;
  skillId: string;
  removeModified?: boolean;
}

export interface SetEnabledSkillInput {
  agentId: string;
  skillId: string;
  enabled: boolean;
}

export function isSkillCategory(value: unknown): value is SkillCategory {
  return isOneOf(SKILL_CATEGORIES, value);
}

export function isSkillNote(value: unknown): value is string {
  return isString(value) && value.length > 0 && value.length <= SKILL_DESCRIPTION_MAX_LENGTH;
}

import { isIdentifier } from "./ipc-bounded-values";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "./runtime-values";

export interface CreateLocalSkillInput {
  agentId: string;
  sourcePath: string;
}
export interface ReviseLocalSkillInput extends CreateLocalSkillInput {
  skillId: string;
  expectedRevision: number;
}
export interface LocalSkillRevisionInput {
  skillId: string;
  revision?: number | undefined;
}
export type InstallLocalSkillInput = LocalSkillRevisionInput & { agentId: string; revision: number };

const SKILL_LEARNING_MODES = ["automatic", "ask", "off"] as const;
export type SkillLearningMode = (typeof SKILL_LEARNING_MODES)[number];
export const DEFAULT_SKILL_LEARNING_MODE: SkillLearningMode = "automatic";

export function isSkillLearningMode(value: unknown): value is SkillLearningMode {
  return isOneOf(SKILL_LEARNING_MODES, value);
}

export interface SkillLearningPreference {
  mode: SkillLearningMode;
}

export interface HostSkillLearning {
  mode: string;
  choices: string[];
}

export function hostSkillLearning({ mode }: SkillLearningPreference): HostSkillLearning {
  return { mode, choices: [...SKILL_LEARNING_MODES] };
}

export function decodeHostSkillLearning(value: unknown): HostSkillLearning {
  if (
    !isDynamicRecord(value) ||
    !isString(value.mode) ||
    !Array.isArray(value.choices) ||
    !value.choices.every(isString)
  )
    throw new Error("Invalid skill learning setting.");
  return { mode: value.mode, choices: [...value.choices] };
}

export interface SaveSkillSuggestionInput {
  agentId: string;
  messageId: string;
}

export interface SaveSkillSuggestionResult {
  saved: boolean;
}

export function parseSaveSkillSuggestion(value: unknown): SaveSkillSuggestionInput {
  if (!isDynamicRecord(value) || !isIdentifier(value.agentId) || !isIdentifier(value.messageId))
    throw new Error("Invalid skill suggestion.");
  return { agentId: value.agentId, messageId: value.messageId };
}

export function decodeSaveSkillSuggestionResult(value: unknown): SaveSkillSuggestionResult {
  if (!isDynamicRecord(value) || !isBoolean(value.saved)) throw new Error("Invalid skill suggestion result.");
  return { saved: value.saved };
}
