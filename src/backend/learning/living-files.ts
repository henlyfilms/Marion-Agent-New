import { copyFile, lstat, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createMarionLogger } from "@marion/logging";
import { Effect, Option, Schema } from "effect";
import { writeFileAtomically } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";

const logger = createMarionLogger("living-files");

export const LIVING_FILE_NAMES = { soul: "SOUL.md", memory: "MEMORY.md", user: "USER.md" } as const;
export type LivingFileKind = keyof typeof LIVING_FILE_NAMES;
const LIVING_KINDS: readonly LivingFileKind[] = ["soul", "user", "memory"];

export const LIVING_FILE_PROMPT_LIMITS: Record<LivingFileKind, number> = {
  soul: 2_000,
  user: 6_000,
  memory: 12_000,
};

const SOUL_SPLIT_LIMIT = LIVING_FILE_PROMPT_LIMITS.soul;
const SOURCE_FILE = "AGENTS.md";
const STATE_DIRECTORY = ".marion";
const MARKER_FILE = "living-files.json";
const BACKUP_DIRECTORY = "backups";

const HEADING_KINDS: readonly { readonly kind: LivingFileKind; readonly pattern: RegExp }[] = [
  {
    kind: "soul",
    pattern: /\b(?:identity|persona|personality|voice|tone|soul|character|who you are|about you|your role)\b/iu,
  },
  {
    kind: "user",
    pattern:
      /\b(?:about (?:me|the (?:owner|user))|the owner|the user|owner profile|user profile|preferences|my family|people)\b/iu,
  },
  {
    kind: "memory",
    pattern: /\b(?:memory|memories|facts|notes|lessons(?: learned)?|learned|decisions|history|context log|journal)\b/iu,
  },
];

export interface InstructionSection {
  readonly heading: string | null;
  readonly text: string;
  readonly kind: LivingFileKind | "rules";
}

export interface InstructionSplitPlan {
  readonly sections: readonly InstructionSection[];
  readonly files: Readonly<Record<LivingFileKind | "rules", string>>;
  readonly moved: readonly LivingFileKind[];
}

function headingLevel(line: string): number | null {
  const match = /^(#{1,6})\s+\S/u.exec(line);
  return match?.[1] ? match[1].length : null;
}

function classify(heading: string): LivingFileKind | null {
  return HEADING_KINDS.find((entry) => entry.pattern.test(heading))?.kind ?? null;
}

function sectionLevel(levels: readonly number[]): number {
  const lowest = Math.min(...levels);
  const titleOnly = levels.filter((level) => level === lowest).length === 1 && levels[0] === lowest;
  const deeper = levels.filter((level) => level > lowest);
  return titleOnly && deeper.length > 0 ? Math.min(...deeper) : lowest;
}

function splitSections(text: string): { heading: string | null; text: string }[] {
  const lines = text.split(/(?<=\n)/u);
  let fenced = false;
  const levels: number[] = [];
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    const level = fenced ? null : headingLevel(line);
    if (level !== null) levels.push(level);
  }
  if (levels.length === 0) return [{ heading: null, text }];
  const top = sectionLevel(levels);
  const sections: { heading: string | null; text: string }[] = [{ heading: null, text: "" }];
  fenced = false;
  for (const line of lines) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    const level = fenced ? null : headingLevel(line);
    if (level === top) sections.push({ heading: line.replace(/^#+\s*/u, "").trim(), text: line });
    else {
      const last = sections.at(-1);
      if (last) last.text += line;
    }
  }
  return sections.filter((section) => section.text.length > 0);
}

export function planInstructionSplit(text: string): InstructionSplitPlan {
  const raw = splitSections(text);
  const classified: InstructionSection[] = raw.map((section) => ({
    ...section,
    kind: section.heading === null ? "rules" : (classify(section.heading) ?? "rules"),
  }));
  const soulSize = classified
    .filter((section) => section.kind === "soul")
    .reduce((sum, section) => sum + section.text.length, 0);
  const sections = classified.map((section) =>
    section.kind === "soul" && soulSize > SOUL_SPLIT_LIMIT ? { ...section, kind: "rules" as const } : section,
  );
  if (sections.map((section) => section.text).join("") !== text)
    return { sections: [{ heading: null, text, kind: "rules" }], files: emptyFiles(text), moved: [] };
  const files = emptyFiles("");
  for (const section of sections) files[section.kind] += section.text;
  const moved = LIVING_KINDS.filter((kind) => files[kind].trim().length > 0);
  if (moved.length === 0) return { sections, files: emptyFiles(text), moved: [] };
  return { sections, files, moved };
}

function emptyFiles(rules: string): Record<LivingFileKind | "rules", string> {
  return { rules, soul: "", user: "", memory: "" };
}

export class LivingFilesFailed extends Schema.TaggedError<LivingFilesFailed>()("LivingFilesFailed", {
  operation: Schema.Literals(["read", "backup", "write", "restore"]),
  cause: Schema.Defect(),
}) {}

const LivingFilesMarker = Schema.Struct({
  version: Schema.Literal(1),
  splitAt: Schema.String,
  backup: Schema.NullOr(Schema.String),
  written: Schema.Array(
    Schema.Struct({ file: Schema.Literals(["SOUL.md", "MEMORY.md", "USER.md"]), text: Schema.String }),
  ),
  restoredAt: Schema.NullOr(Schema.String),
});
type LivingFilesMarker = typeof LivingFilesMarker.Type;
const decodeMarker = Schema.decodeUnknownEffect(Schema.fromJsonString(LivingFilesMarker));

export type InstructionSplitResult =
  | { readonly status: "split"; readonly backup: string; readonly moved: readonly LivingFileKind[] }
  | { readonly status: "already" | "nothing" | "no-file" | "kept-existing" };

export type InstructionRestoreResult =
  | { readonly status: "restored"; readonly keptEdited: readonly string[] }
  | { readonly status: "not-split" | "already-restored" };

const io = <A>(operation: LivingFilesFailed["operation"], run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new LivingFilesFailed({ operation, cause }) });

const readOptional = (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, "utf8"),
    catch: (cause) => cause,
  }).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      isMissingFileError(cause)
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(new LivingFilesFailed({ operation: "read", cause })),
    ),
  );

const isRegularFile = (path: string) =>
  Effect.tryPromise({ try: () => lstat(path), catch: (cause) => cause }).pipe(
    Effect.map((entry) => entry.isFile()),
    Effect.catch((cause) =>
      isMissingFileError(cause)
        ? Effect.succeed(false)
        : Effect.fail(new LivingFilesFailed({ operation: "read", cause })),
    ),
  );

const exists = (path: string) =>
  Effect.tryPromise({ try: () => lstat(path), catch: (cause) => cause }).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      isMissingFileError(cause)
        ? Effect.succeed(false)
        : Effect.fail(new LivingFilesFailed({ operation: "read", cause })),
    ),
  );

const writeText = (operation: LivingFilesFailed["operation"], path: string, text: string | Uint8Array) =>
  writeFileAtomically(path, text, { createDirectory: true }).pipe(
    Effect.mapError((error) => new LivingFilesFailed({ operation, cause: error.cause })),
  );

const markerPath = (workspace: string) => join(workspace, STATE_DIRECTORY, MARKER_FILE);

const readMarker = Effect.fn("LivingFiles.readMarker")(function* (workspace: string) {
  const text = yield* readOptional(markerPath(workspace));
  if (Option.isNone(text)) return Option.none<LivingFilesMarker>();
  return Option.some(
    yield* decodeMarker(text.value).pipe(
      Effect.mapError((cause) => new LivingFilesFailed({ operation: "read", cause })),
    ),
  );
});

const writeMarker = (workspace: string, marker: LivingFilesMarker) =>
  writeText("write", markerPath(workspace), `${JSON.stringify(marker, null, 2)}\n`);

export const splitInstructionsFile = Effect.fn("LivingFiles.split")(function* (workspace: string, now: Date) {
  if (Option.isSome(yield* readMarker(workspace))) return { status: "already" } satisfies InstructionSplitResult;
  const sourcePath = join(workspace, SOURCE_FILE);
  if (!(yield* isRegularFile(sourcePath))) return { status: "no-file" } satisfies InstructionSplitResult;
  for (const name of Object.values(LIVING_FILE_NAMES))
    if (yield* exists(join(workspace, name))) return { status: "kept-existing" } satisfies InstructionSplitResult;
  const original = yield* io("read", () => readFile(sourcePath));
  const text = original.toString("utf8");
  const plan = planInstructionSplit(text);
  const splitAt = now.toISOString();
  if (plan.moved.length === 0 || Buffer.from(text, "utf8").compare(original) !== 0) {
    yield* writeMarker(workspace, { version: 1, splitAt, backup: null, written: [], restoredAt: null });
    return { status: "nothing" } satisfies InstructionSplitResult;
  }
  const backupName = `${SOURCE_FILE}.${splitAt.replace(/[:.]/gu, "-")}.bak`;
  const backup = join(workspace, STATE_DIRECTORY, BACKUP_DIRECTORY, backupName);
  yield* writeText("backup", backup, "");
  yield* io("backup", () => copyFile(sourcePath, backup));
  const copied = yield* io("backup", () => readFile(backup));
  if (copied.compare(original) !== 0)
    return yield* new LivingFilesFailed({
      operation: "backup",
      cause: new Error("The backup differs from AGENTS.md."),
    });
  const written = plan.moved.map((kind) => ({ file: LIVING_FILE_NAMES[kind], text: plan.files[kind] }));
  const apply = Effect.gen(function* () {
    for (const entry of written) yield* writeText("write", join(workspace, entry.file), entry.text);
    yield* writeText("write", sourcePath, plan.files.rules);
    yield* writeMarker(workspace, { version: 1, splitAt, backup: backupName, written, restoredAt: null });
  });
  yield* apply.pipe(
    Effect.catch((failure) =>
      Effect.gen(function* () {
        logger.warn("Could not split AGENTS.md. Marion Agent puts the original file back.", { error: failure.cause });
        yield* io("restore", () => copyFile(backup, sourcePath));
        for (const entry of written) yield* io("restore", () => rm(join(workspace, entry.file), { force: true }));
        return yield* failure;
      }),
    ),
  );
  logger.info("Split AGENTS.md into living files.", { moved: plan.moved });
  return { status: "split", backup, moved: plan.moved } satisfies InstructionSplitResult;
});

export const restoreInstructionsFile = Effect.fn("LivingFiles.restore")(function* (workspace: string, now: Date) {
  const marker = yield* readMarker(workspace);
  if (Option.isNone(marker) || marker.value.backup === null)
    return { status: "not-split" } satisfies InstructionRestoreResult;
  if (marker.value.restoredAt !== null) return { status: "already-restored" } satisfies InstructionRestoreResult;
  const backup = join(workspace, STATE_DIRECTORY, BACKUP_DIRECTORY, marker.value.backup);
  const bytes = yield* io("restore", () => readFile(backup));
  yield* writeText("restore", join(workspace, SOURCE_FILE), bytes);
  const keptEdited: string[] = [];
  for (const entry of marker.value.written) {
    const path = join(workspace, entry.file);
    const current = yield* readOptional(path);
    if (Option.isNone(current)) continue;
    if (current.value === entry.text) yield* io("restore", () => rm(path, { force: true }));
    else keptEdited.push(entry.file);
  }
  yield* writeMarker(workspace, { ...marker.value, restoredAt: now.toISOString() });
  return { status: "restored", keptEdited } satisfies InstructionRestoreResult;
});

export interface LivingFileText {
  readonly kind: LivingFileKind;
  readonly fileName: string;
  readonly text: string;
  readonly truncated: boolean;
}

export const readLivingFiles = Effect.fn("LivingFiles.read")(function* (workspace: string) {
  const files: LivingFileText[] = [];
  for (const kind of LIVING_KINDS) {
    const fileName = LIVING_FILE_NAMES[kind];
    const path = join(workspace, fileName);
    if (!(yield* isRegularFile(path))) continue;
    const text = yield* readOptional(path);
    if (Option.isNone(text)) continue;
    const trimmed = text.value.trim();
    if (!trimmed) continue;
    const limit = LIVING_FILE_PROMPT_LIMITS[kind];
    files.push({ kind, fileName, text: trimmed.slice(0, limit), truncated: trimmed.length > limit });
  }
  return files;
});
