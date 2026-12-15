import {
  type AgentCompaction,
  type AgentFailoverPolicy,
  type AgentRoleMode,
  agentEditsProjects,
  resolveAgentFailoverPolicy,
} from "@marion/contracts/ipc";

export const TEAM_TEXT_CHARACTERS_PER_TOKEN = 4;

export function estimateTeamTextTokens(text: string): number {
  return Math.ceil(text.length / TEAM_TEXT_CHARACTERS_PER_TOKEN);
}

export function universalMemoryTokens(text: string): number {
  return estimateTeamTextTokens(`- ${text}\n`);
}

export interface TeamSkillFootprint {
  readonly eachTurn: number;
  readonly whenUsed: number;
}

export function universalSkillFootprint(skill: {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
}): TeamSkillFootprint {
  return {
    eachTurn: estimateTeamTextTokens(`${skill.name}: ${skill.description}\n`),
    whenUsed: estimateTeamTextTokens(skill.instructions),
  };
}

export const TEAM_CONFLICT_RULES = [
  "forcesDelegation",
  "forcesDirectEdits",
  "permissionMode",
  "skipsApprovals",
  "switchesProvider",
  "holdsProvider",
  "rotatesChat",
  "limitsVerification",
  "fixedModel",
] as const;
export type TeamConflictRule = (typeof TEAM_CONFLICT_RULES)[number];

export type TeamConflictSetting = "roleMode" | "fullAccess" | "failoverPolicy" | "compaction" | "model";

export interface TeamConflictItem {
  readonly id: string;
  readonly kind: "skill" | "memory";
  readonly name: string;
  readonly text: string;
}

export interface TeamConflictBot {
  readonly id: string;
  readonly roleMode?: AgentRoleMode | undefined;
  readonly failoverPolicy?: AgentFailoverPolicy | undefined;
  readonly compaction?: AgentCompaction | undefined;
}

export interface TeamConflict {
  readonly itemId: string;
  readonly itemKind: "skill" | "memory";
  readonly itemName: string;
  readonly rule: TeamConflictRule;
  readonly setting: TeamConflictSetting;
  readonly sentences: readonly string[];
  readonly agentIds: readonly string[];
}

interface RuleDefinition {
  readonly rule: TeamConflictRule;
  readonly setting: TeamConflictSetting;
  readonly matches: (sentence: string) => boolean;
  readonly scope: { readonly kind: "owner"; readonly applies: (fullAccess: boolean) => boolean } | BotScope;
}

interface BotScope {
  readonly kind: "bot";
  readonly applies: (bot: TeamConflictBot) => boolean;
}

const NEGATION = /\b(?:never|not|don't|do not|no)\b/iu;
const MODEL_ID = /\b(?:claude-(?:opus|sonnet|haiku)-[\w.-]+|gpt-\d[\w.-]*|gemini-\d[\w.-]*|o\d-[\w.-]+)\b/iu;
const EFFORT_LEVEL =
  /\beffort\b[^.|]{0,25}\b(?:low|medium|high|xhigh|max)\b|\b(?:low|medium|high|xhigh|max)\b[^.|]{0,10}\beffort\b/iu;
const FIXED_CHOICE = /\b(?:default|always|all|every|keep|use)\b/iu;

type SentenceTest = RegExp | ((sentence: string) => boolean);

function anyOf(...tests: readonly SentenceTest[]): (sentence: string) => boolean {
  return (sentence) => tests.some((test) => (test instanceof RegExp ? test.test(sentence) : test(sentence)));
}

function unlessNegated(pattern: RegExp): (sentence: string) => boolean {
  return (sentence) => {
    const match = pattern.exec(sentence);
    return match !== null && !NEGATION.test(sentence.slice(0, match.index));
  };
}

const everyBot: BotScope = { kind: "bot", applies: () => true };

const RULES: readonly RuleDefinition[] = [
  {
    rule: "forcesDelegation",
    setting: "roleMode",
    matches: anyOf(
      /\bproject work goes to builders\b/iu,
      /\bsend (?:all )?project work to builders\b/iu,
      /\bbuilders\b[^.]{0,40}\bdo the project work\b/iu,
      /\byou are the reporter\b/iu,
      /\breporter[- ]only\b/iu,
      /\bnever (?:edit|change)\b[^.]{0,40}\b(?:project|code|repositor(?:y|ies))\b/iu,
    ),
    scope: { kind: "bot", applies: (bot) => agentEditsProjects(bot) },
  },
  {
    rule: "forcesDirectEdits",
    setting: "roleMode",
    matches: anyOf(
      /\byou are (?:a|the) builder\b/iu,
      /\bnever (?:delegate|dispatch|start a builder|call marion\.ask_coder)\b/iu,
      /\b(?:always )?(?:edit|change) (?:the )?(?:project )?(?:code|files) (?:yourself|directly)\b/iu,
    ),
    scope: { kind: "bot", applies: (bot) => !agentEditsProjects(bot) },
  },
  {
    rule: "permissionMode",
    setting: "fullAccess",
    matches: anyOf(
      /\bauto\b`?[^.]{0,20}\b(?:permission )?mode\b/iu,
      /\bdon'?t[- ]ask\b[^.]{0,20}\bmode\b/iu,
      /\bpause\b[^.]{0,60}\bapproval\b/iu,
      /\b(?:requires?|needs?|ask for|wait for) (?:the )?(?:user|owner)?\s?approval\b/iu,
    ),
    scope: { kind: "owner", applies: (fullAccess) => fullAccess },
  },
  {
    rule: "skipsApprovals",
    setting: "fullAccess",
    matches: anyOf(
      unlessNegated(/\bbypassPermissions\b/iu),
      unlessNegated(/\bskip (?:the |all )?approvals?\b/iu),
      unlessNegated(/\b(?:use|run in|launch in) (?:the )?don'?t[- ]ask mode\b/iu),
    ),
    scope: { kind: "owner", applies: (fullAccess) => !fullAccess },
  },
  {
    rule: "switchesProvider",
    setting: "failoverPolicy",
    matches: anyOf(
      /\bfallbacks?\b/iu,
      /\bquota order\b/iu,
      /\bmove (?:the )?(?:reporters?|builders?|bots?|agents?)\b[^.]{0,60}\bto\b/iu,
      /\bswitch (?:to|providers?|models?)\b/iu,
      /\bwhen\b[^.]{0,40}\b(?:limit is (?:close|near|hit|reached)|is too low|runs? (?:too )?low|runs out)\b/iu,
    ),
    scope: everyBot,
  },
  {
    rule: "holdsProvider",
    setting: "failoverPolicy",
    matches: anyOf(
      /\bnever (?:silently )?(?:substitute|switch|fall back|change)\b[^.]{0,40}\bprovider\b/iu,
      /\bpark the work\b/iu,
      /\bwait for (?:the )?(?:quota |usage |limit )?reset\b/iu,
    ),
    scope: { kind: "bot", applies: (bot) => resolveAgentFailoverPolicy(bot) === "backup" },
  },
  {
    rule: "rotatesChat",
    setting: "compaction",
    matches: anyOf(
      /\bafter (?:one|1|a single|the first) compaction\b/iu,
      /\bstart_new_chat\b/iu,
      /\b(?:fresh|new) chat\b[^.]{0,60}\b(?:context|compaction)\b/iu,
      /\b(?:context|compaction)\b[^.]{0,60}\b(?:fresh|new) chat\b/iu,
      /\bcontext\b[^.]{0,30}\b\d{1,3}\s?%/iu,
      /\brotate (?:the )?chats?\b/iu,
    ),
    scope: everyBot,
  },
  {
    rule: "limitsVerification",
    setting: "roleMode",
    matches: anyOf(
      /\btest narrowly\b/iu,
      /\bafter (?:two|three|four|five|\d+) failed (?:tries|attempts)\b/iu,
      /\bgive up after\b/iu,
      /\breport of at most \d+ lines\b/iu,
      unlessNegated(/\bskip (?:the )?(?:tests|checks|verification)\b/iu),
    ),
    scope: { kind: "bot", applies: (bot) => agentEditsProjects(bot) },
  },
  {
    rule: "fixedModel",
    setting: "model",
    matches: (sentence) =>
      (MODEL_ID.test(sentence) || EFFORT_LEVEL.test(sentence)) &&
      unlessNegated(FIXED_CHOICE)(sentence) &&
      !/^\|.*\|$/u.test(sentence),
    scope: everyBot,
  },
];

const FRONTMATTER_KEY = /^(?:name|description):\s*/u;

export function teamTextSentences(text: string): string[] {
  const sentences: string[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine
      .trim()
      .replace(FRONTMATTER_KEY, "")
      .replace(/^(?:#+|[-*]|\d+\.)\s+/u, "")
      .replace(/^"|"$/gu, "")
      .trim();
    if (line === "" || line === "---") continue;
    for (const part of line.split(/(?<=[.!?])\s+(?=[A-Z`(])/u)) {
      const sentence = part.trim();
      if (sentence !== "") sentences.push(sentence);
    }
  }
  return sentences;
}

export function detectTeamConflicts(input: {
  readonly items: readonly TeamConflictItem[];
  readonly bots: readonly TeamConflictBot[];
  readonly fullAccess: boolean;
}): TeamConflict[] {
  const conflicts: TeamConflict[] = [];
  for (const item of input.items) {
    const sentences = teamTextSentences(item.text);
    for (const definition of RULES) {
      const agentIds =
        definition.scope.kind === "owner"
          ? definition.scope.applies(input.fullAccess)
            ? input.bots.map((bot) => bot.id)
            : null
          : affectedBots(definition.scope, input.bots);
      if (agentIds === null) continue;
      const matched = [...new Set(sentences.filter(definition.matches))];
      if (matched.length === 0) continue;
      conflicts.push({
        itemId: item.id,
        itemKind: item.kind,
        itemName: item.name,
        rule: definition.rule,
        setting: definition.setting,
        sentences: matched,
        agentIds,
      });
    }
  }
  return conflicts;
}

function affectedBots(scope: BotScope, bots: readonly TeamConflictBot[]): string[] | null {
  const ids = bots.filter(scope.applies).map((bot) => bot.id);
  return ids.length > 0 ? ids : null;
}
