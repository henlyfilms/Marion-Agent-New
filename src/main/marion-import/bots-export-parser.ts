import { Schema } from "effect";

const Instant = Schema.String.check(Schema.isMaxLength(64));
const NullableText = Schema.NullOr(Schema.String);

export const MarionExportMemory = Schema.Struct({
  id: Schema.NonEmptyString,
  source: Schema.String,
  createdAt: Instant,
  text: Schema.String,
});
export type MarionExportMemory = typeof MarionExportMemory.Type;

export const MarionExportUniversalMemory = Schema.Struct({
  id: Schema.NonEmptyString,
  createdAt: Instant,
  updatedAt: Instant,
  text: Schema.String,
});
export type MarionExportUniversalMemory = typeof MarionExportUniversalMemory.Type;

export const MarionExportSkill = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  body: Schema.String,
  createdAt: Instant,
  updatedAt: Instant,
});
export type MarionExportSkill = typeof MarionExportSkill.Type;

export const MarionExportRoutine = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  schedule: Schema.String,
  timezone: NullableText,
  enabled: Schema.Boolean,
  triggerId: NullableText,
  triggerConfig: NullableText,
  lastRunAt: Schema.NullOr(Instant),
  createdAt: Schema.NullOr(Instant),
  prompt: Schema.String,
});
export type MarionExportRoutine = typeof MarionExportRoutine.Type;

export const MarionExportBot = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  job: Schema.String,
  role: NullableText,
  isPrimary: Schema.Boolean,
  kind: Schema.String,
  mode: Schema.String,
  templateId: NullableText,
  parentBotId: NullableText,
  color: Schema.String,
  shape: Schema.String,
  glow: Schema.Boolean,
  stemColor: NullableText,
  avatarImage: NullableText,
  workFx: NullableText,
  pinned: Schema.Boolean,
  hidden: Schema.Boolean,
  sortPosition: Schema.NullOr(Schema.Number),
  voice: NullableText,
  voiceSpeed: Schema.NullOr(Schema.Number),
  voiceLanguage: NullableText,
  chatProvider: NullableText,
  model: NullableText,
  chatEffort: NullableText,
  effort: NullableText,
  fullAccess: Schema.Boolean,
  appAccess: Schema.Array(Schema.String),
  desktopAlwaysOn: Schema.Boolean,
  createdAt: Schema.NullOr(Instant),
  instructions: Schema.String,
  integrations: Schema.Array(Schema.String),
  memories: Schema.Array(MarionExportMemory),
  skills: Schema.Array(MarionExportSkill),
  routines: Schema.Array(MarionExportRoutine),
});
export type MarionExportBot = typeof MarionExportBot.Type;

export const MarionProviderDefault = Schema.Struct({
  provider: Schema.String,
  model: NullableText,
  effort: NullableText,
});
export type MarionProviderDefault = typeof MarionProviderDefault.Type;

export const MarionBotsExport = Schema.Struct({
  exportedAt: Schema.NullOr(Instant),
  defaultChatProvider: NullableText,
  providerDefaults: Schema.Array(MarionProviderDefault),
  universalMemories: Schema.Array(MarionExportUniversalMemory),
  universalSkills: Schema.Array(MarionExportSkill),
  bots: Schema.Array(MarionExportBot),
  archivedBotCount: Schema.Number,
});
export type MarionBotsExport = typeof MarionBotsExport.Type;

export class MarionExportParseError extends Schema.TaggedError<MarionExportParseError>()("MarionExportParseError", {
  line: Schema.Number,
  reason: Schema.String,
}) {}

type Cell = string | null;
type Table = ReadonlyMap<string, Cell>;

const FENCE_OPEN = /^(`{3,})text$/u;
const MEMORY_HEADER = /^\*\*Memory \d+\*\* — id `([^`]+)` · source `([^`]*)` · created (\S+)$/u;
const STAMP_LINE = /^- id: `([^`]+)` · created: (\S+) · updated: (\S+)$/u;
const TABLE_ROW = /^\| (.+?) \| (.*) \|$/u;
const NUMBERED_STAMP = /^`(-?\d+)` \((\S+)\)$/u;
const PROVIDER_DEFAULT =
  /^- \*\*(\w+) default model & effort\*\* \(`subscription_model_preferences`\): (?:model `([^`]*)`, effort `([^`]*)`|_not set.*_)$/u;
const DEFAULT_PROVIDER = /^- \*\*Default chat provider\*\* \(`chat_provider_preferences`\): `([^`]+)`$/u;
const EXPORTED_AT = /^- \*\*Exported at:\*\* (\S+)$/u;
const ARCHIVED_COUNT = /^\| Archived\/deleted bots \(contents omitted\) \| (\d+) \|$/u;

class Cursor {
  index = 0;
  constructor(readonly lines: readonly string[]) {}

  get done(): boolean {
    return this.index >= this.lines.length;
  }

  get line(): string {
    return this.lines[this.index] ?? "";
  }

  fail(reason: string): never {
    throw new MarionExportParseError({ line: this.index + 1, reason });
  }

  skipBlank(): void {
    while (!this.done && this.line.trim() === "") this.index += 1;
  }

  peekHeading(level: number): string | null {
    const prefix = `${"#".repeat(level)} `;
    return this.line.startsWith(prefix) ? this.line.slice(prefix.length) : null;
  }

  expect(pattern: RegExp, what: string): RegExpExecArray {
    this.skipBlank();
    const match = pattern.exec(this.line);
    if (!match) this.fail(`Expected ${what}.`);
    this.index += 1;
    return match;
  }

  expectExact(text: string): void {
    this.skipBlank();
    if (this.line !== text) this.fail(`Expected "${text}".`);
    this.index += 1;
  }

  fence(): string {
    this.skipBlank();
    const open = FENCE_OPEN.exec(this.line);
    if (!open?.[1]) this.fail("Expected a text block.");
    const close = open[1];
    const start = this.index + 1;
    let end = start;
    while (end < this.lines.length && this.lines[end] !== close) end += 1;
    if (end >= this.lines.length) this.fail("The text block has no end.");
    this.index = end + 1;
    return this.lines.slice(start, end).join("\n");
  }

  table(): Table {
    this.skipBlank();
    if (this.line !== "| Field | Value |") this.fail("Expected a field table.");
    this.index += 2;
    const rows = new Map<string, Cell>();
    while (!this.done && this.line.startsWith("|")) {
      const row = TABLE_ROW.exec(this.line);
      if (!row?.[1] || row[2] === undefined) this.fail("The table row is invalid.");
      rows.set(row[1], cellValue(row[2]));
      this.index += 1;
    }
    return rows;
  }

  advanceToHeading(level: number): string | null {
    while (!this.done) {
      for (let current = 2; current <= level; current += 1) {
        const heading = this.peekHeading(current);
        if (heading !== null) return current === level ? heading : null;
      }
      this.index += 1;
    }
    return null;
  }
}

function cellValue(raw: string): Cell {
  const text = raw.trim();
  if (text === "_null_") return null;
  const numbered = NUMBERED_STAMP.exec(text);
  if (numbered?.[2]) return numbered[2];
  if (text.startsWith("`") && text.endsWith("`") && text.length >= 2) return text.slice(1, -1);
  return text;
}

function field(cursor: Cursor, table: Table, name: string): Cell {
  if (!table.has(name)) cursor.fail(`The table has no "${name}" field.`);
  return table.get(name) ?? null;
}

function textField(cursor: Cursor, table: Table, name: string): string {
  return field(cursor, table, name) ?? "";
}

function flag(cursor: Cursor, table: Table, name: string): boolean {
  const value = field(cursor, table, name);
  if (value !== "0" && value !== "1") cursor.fail(`The "${name}" field is not 0 or 1.`);
  return value === "1";
}

function numberField(cursor: Cursor, table: Table, name: string): number | null {
  const value = field(cursor, table, name);
  if (value === null) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) cursor.fail(`The "${name}" field is not a number.`);
  return number;
}

function listField(cursor: Cursor, table: Table, name: string): string[] {
  const value = field(cursor, table, name);
  if (value === null || value === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    cursor.fail(`The "${name}" field is not a list.`);
  }
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string"))
    cursor.fail(`The "${name}" field is not a list of text.`);
  return parsed;
}

function parseSkill(cursor: Cursor, name: string): MarionExportSkill {
  const [, id = "", createdAt = "", updatedAt = ""] = cursor.expect(STAMP_LINE, "the skill id line");
  cursor.expectExact("- **description:**");
  const description = cursor.fence();
  cursor.expectExact("- **body:**");
  const body = cursor.fence();
  return { id, name, description, body, createdAt, updatedAt };
}

function parseRoutine(cursor: Cursor, name: string): MarionExportRoutine {
  const table = cursor.table();
  cursor.expectExact("**prompt:**");
  const prompt = cursor.fence();
  return {
    id: textField(cursor, table, "id"),
    name,
    schedule: textField(cursor, table, "schedule"),
    timezone: field(cursor, table, "timezone"),
    enabled: flag(cursor, table, "enabled"),
    triggerId: field(cursor, table, "trigger_id"),
    triggerConfig: field(cursor, table, "trigger_config"),
    lastRunAt: field(cursor, table, "last_run_at"),
    createdAt: field(cursor, table, "created_at"),
    prompt,
  };
}

function parseMemories(cursor: Cursor): MarionExportMemory[] {
  const memories: MarionExportMemory[] = [];
  for (;;) {
    cursor.skipBlank();
    const header = MEMORY_HEADER.exec(cursor.line);
    if (!header) return memories;
    cursor.index += 1;
    const [, id = "", source = "", createdAt = ""] = header;
    memories.push({ id, source, createdAt, text: cursor.fence() });
  }
}

function parseIntegrations(cursor: Cursor): string[] {
  cursor.skipBlank();
  if (cursor.line === "_none_") {
    cursor.index += 1;
    return [];
  }
  const names = [...cursor.line.matchAll(/`([^`]+)`/gu)].flatMap((match) => (match[1] ? [match[1]] : []));
  if (names.length === 0) cursor.fail("The integrations line is invalid.");
  cursor.index += 1;
  return names;
}

function expectSection(cursor: Cursor, level: number, prefix: string): void {
  for (;;) {
    const heading = cursor.advanceToHeading(level);
    if (heading === null) cursor.fail(`Expected the "${prefix}" section.`);
    cursor.index += 1;
    if (heading.startsWith(prefix)) return;
  }
}

function parseBot(cursor: Cursor, name: string): MarionExportBot {
  cursor.expectExact("**Description:**");
  const description = cursor.fence();
  expectSection(cursor, 4, "Identity & Role");
  const identity = cursor.table();
  expectSection(cursor, 4, "Appearance & UI");
  const appearance = cursor.table();
  expectSection(cursor, 4, "Model & Reasoning");
  const model = cursor.table();
  expectSection(cursor, 4, "Access, Desktop & Orchestration");
  const access = cursor.table();
  expectSection(cursor, 4, "State & Timestamps");
  const state = cursor.table();
  expectSection(cursor, 4, "Full Instructions");
  const instructions = cursor.fence();
  expectSection(cursor, 4, "Integrations");
  const integrations = parseIntegrations(cursor);
  expectSection(cursor, 4, "Per-Bot Memories");
  const memories = parseMemories(cursor);
  expectSection(cursor, 4, "Per-Bot Skills");
  const skills: MarionExportSkill[] = [];
  for (;;) {
    const heading = cursor.advanceToHeading(5);
    if (heading === null || !heading.startsWith("Skill: ")) break;
    cursor.index += 1;
    skills.push(parseSkill(cursor, heading.slice("Skill: ".length)));
  }
  expectSection(cursor, 4, "Per-Bot Routines");
  const routines: MarionExportRoutine[] = [];
  for (;;) {
    const heading = cursor.advanceToHeading(5);
    if (heading === null || !heading.startsWith("Routine: ")) break;
    cursor.index += 1;
    routines.push(parseRoutine(cursor, heading.slice("Routine: ".length)));
  }
  const checkName = textField(cursor, identity, "name");
  if (checkName !== name) cursor.fail(`The heading "${name}" and the name "${checkName}" differ.`);
  return {
    id: textField(cursor, identity, "id"),
    name,
    description,
    job: textField(cursor, identity, "job (label)"),
    role: field(cursor, identity, "role"),
    isPrimary: flag(cursor, identity, "is_primary (executive/primary)"),
    kind: textField(cursor, identity, "kind"),
    mode: textField(cursor, identity, "mode"),
    templateId: field(cursor, identity, "template_id"),
    parentBotId: field(cursor, identity, "parent_bot_id"),
    color: textField(cursor, appearance, "color"),
    shape: textField(cursor, appearance, "shape"),
    glow: flag(cursor, appearance, "glow"),
    stemColor: field(cursor, appearance, "stem_color"),
    avatarImage: field(cursor, appearance, "avatar_image"),
    workFx: field(cursor, appearance, "work_fx"),
    pinned: flag(cursor, appearance, "pinned (starred)"),
    hidden: flag(cursor, appearance, "hidden"),
    sortPosition: numberField(cursor, appearance, "sort_position"),
    voice: field(cursor, appearance, "voice"),
    voiceSpeed: numberField(cursor, appearance, "voice_speed"),
    voiceLanguage: field(cursor, appearance, "voice_language"),
    chatProvider: field(cursor, model, "chat_provider"),
    model: field(cursor, model, "model"),
    chatEffort: field(cursor, model, "chat_effort"),
    effort: field(cursor, model, "effort"),
    fullAccess: flag(cursor, access, "full_access"),
    appAccess: listField(cursor, access, "app_access"),
    desktopAlwaysOn: flag(cursor, access, "desktop_always_on"),
    createdAt: field(cursor, state, "created_at"),
    instructions,
    integrations,
    memories,
    skills,
    routines,
  };
}

function parseHeader(cursor: Cursor): {
  exportedAt: string | null;
  defaultChatProvider: string | null;
  providerDefaults: MarionProviderDefault[];
  archivedBotCount: number;
} {
  let exportedAt: string | null = null;
  let defaultChatProvider: string | null = null;
  let archivedBotCount = 0;
  const providerDefaults: MarionProviderDefault[] = [];
  while (!cursor.done && !cursor.line.startsWith("## Universal Memories")) {
    const line = cursor.line;
    const exported = EXPORTED_AT.exec(line);
    if (exported?.[1]) exportedAt = exported[1];
    const archived = ARCHIVED_COUNT.exec(line);
    if (archived?.[1]) archivedBotCount = Number(archived[1]);
    const chosen = DEFAULT_PROVIDER.exec(line);
    if (chosen?.[1]) defaultChatProvider = chosen[1];
    const preference = PROVIDER_DEFAULT.exec(line);
    if (preference?.[1])
      providerDefaults.push({ provider: preference[1], model: preference[2] ?? null, effort: preference[3] ?? null });
    cursor.index += 1;
  }
  return { exportedAt, defaultChatProvider, providerDefaults, archivedBotCount };
}

export function parseMarionBotsExport(markdown: string): MarionBotsExport {
  const cursor = new Cursor(markdown.replace(/\r\n?/gu, "\n").split("\n"));
  if (cursor.line !== "# Marion Agent — Bots Export") cursor.fail("This file is not a Marion Agent bots export.");
  const header = parseHeader(cursor);

  expectSection(cursor, 2, "Universal Memories");
  const universalMemories: MarionExportUniversalMemory[] = [];
  for (;;) {
    const heading = cursor.advanceToHeading(3);
    if (heading === null) break;
    cursor.index += 1;
    const [, id = "", createdAt = "", updatedAt = ""] = cursor.expect(
      /^- id: `([^`]+)` · created: (\S+) · updated: (\S+)$/u,
      "the memory id line",
    );
    universalMemories.push({ id, createdAt, updatedAt, text: cursor.fence() });
  }

  expectSection(cursor, 2, "Universal Skills");
  const universalSkills: MarionExportSkill[] = [];
  for (;;) {
    const heading = cursor.advanceToHeading(3);
    if (heading === null) break;
    cursor.index += 1;
    universalSkills.push(parseSkill(cursor, heading));
  }

  expectSection(cursor, 2, "Active Bots");
  const bots: MarionExportBot[] = [];
  for (;;) {
    const heading = cursor.advanceToHeading(3);
    if (heading === null) break;
    cursor.index += 1;
    bots.push(parseBot(cursor, heading));
  }

  const ids = new Set<string>();
  const remember = (id: string): void => {
    if (ids.has(id)) cursor.fail(`The id "${id}" is used twice.`);
    ids.add(id);
  };
  for (const memory of universalMemories) remember(memory.id);
  for (const skill of universalSkills) remember(skill.id);
  for (const bot of bots) {
    remember(bot.id);
    for (const memory of bot.memories) remember(memory.id);
    for (const skill of bot.skills) remember(skill.id);
    for (const routine of bot.routines) remember(routine.id);
  }

  return Schema.decodeUnknownSync(MarionBotsExport)({ ...header, universalMemories, universalSkills, bots });
}
