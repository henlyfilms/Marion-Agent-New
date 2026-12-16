import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, chmod, lstat, mkdir, open, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  AGENT_INSTRUCTIONS_READ_LIMIT,
  type LearningLivingFile,
  type LearningUnsplitReason,
} from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Effect, Option, Schema, Semaphore } from "effect";
import { writeFileAtomically } from "../atomic-json-file";
import { isMissingFileError } from "../file-errors";
import { isPathInside } from "../path-containment";
import {
  findLearnedBlock,
  LEARNED_BLOCK_LIMITS,
  LEARNED_FILE_KINDS,
  type LearnedFileItem,
  learnedBlock,
  textOutsideLearnedBlock,
  withLearnedBlock,
} from "./learned-block";

const logger = createMarionLogger("living-files");

const LIVING_FILE_NAMES = { soul: "SOUL.md", memory: "MEMORY.md", user: "USER.md" } as const;
type LivingFileKind = keyof typeof LIVING_FILE_NAMES;
const LIVING_KINDS: readonly LivingFileKind[] = ["soul", "user", "memory"];

export const LIVING_FILE_PROMPT_LIMITS: Readonly<Record<LivingFileKind, number>> = {
  soul: 2_000,
  user: 6_000,
  memory: 12_000,
};

const LIVING_FILE_READ_BYTES = 4;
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

interface InstructionSection {
  readonly heading: string | null;
  readonly text: string;
  readonly kind: LivingFileKind | "rules";
}

interface InstructionSplitPlan {
  readonly sections: readonly InstructionSection[];
  readonly files: Readonly<Record<LivingFileKind | "rules", string>>;
  readonly moved: readonly LivingFileKind[];
}

const CAPITAL_HEADING_LEVEL = 7;
const PLAIN_HEADING_LEVEL = 8;
const PLAIN_HEADING_CHARACTERS = 60;
const PLAIN_HEADING_WORDS = 6;
const CAPITAL_HEADING = /^[\p{Lu}][\p{Lu}\d &/'’()-]*:?$/u;
const PLAIN_HEADING = /^[\p{Lu}][\p{L}\p{M}\d &/'’()-]*:$/u;
const SENTENCE_START =
  /^(?:a|add|all|always|an|and|answer|any|as|ask|at|avoid|because|before|but|call|check|do|don['’]?t|each|every|example|examples|first|follow|for|from|give|here|how|if|important|in|include|it|keep|make|must|never|no|note|on|only|or|please|read|remember|run|see|send|should|so|stop|such|tell|that|then|there|these|this|those|to|use|warning|we|when|where|while|with|write|you)\b/iu;

function headingLevel(line: string): number | null {
  const match = /^(#{1,6})\s+\S/u.exec(line);
  return match?.[1] ? match[1].length : null;
}

function plainHeadingLevel(lines: readonly string[], index: number): number | null {
  const heading = (lines[index] ?? "").trimEnd();
  if (heading.length > PLAIN_HEADING_CHARACTERS || heading.split(/\s+/u).length > PLAIN_HEADING_WORDS) return null;
  if (index > 0 && (lines[index - 1] ?? "").trim() !== "") return null;
  if (!lines.slice(index + 1).some((line) => line.trim() !== "")) return null;
  if (SENTENCE_START.test(heading)) return null;
  if (CAPITAL_HEADING.test(heading) && (heading.match(/\p{Lu}/gu)?.length ?? 0) >= 4) return CAPITAL_HEADING_LEVEL;
  return PLAIN_HEADING.test(heading) ? PLAIN_HEADING_LEVEL : null;
}

function headingLevels(lines: readonly string[]): (number | null)[] {
  let fenced = false;
  return lines.map((line, index) => {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    return fenced ? null : (headingLevel(line) ?? plainHeadingLevel(lines, index));
  });
}

function headingText(line: string): string {
  return line
    .replace(/^#+\s*/u, "")
    .trim()
    .replace(/:$/u, "");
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
  const found = headingLevels(lines);
  const levels = found.filter((level) => level !== null);
  if (levels.length === 0) return [{ heading: null, text }];
  const top = sectionLevel(levels);
  const sections: { heading: string | null; text: string }[] = [{ heading: null, text: "" }];
  for (const [index, line] of lines.entries()) {
    const last = sections.at(-1);
    if (found[index] === top) sections.push({ heading: headingText(line), text: line });
    else if (last) last.text += line;
  }
  return sections.filter((section) => section.text.length > 0);
}

function withinLimits(sections: readonly InstructionSection[]): InstructionSection[] {
  const used: Record<LivingFileKind, number> = { soul: 0, user: 0, memory: 0 };
  const soulSize = sections
    .filter((section) => section.kind === "soul")
    .reduce((sum, section) => sum + section.text.length, 0);
  return sections.map((section) => {
    if (section.kind === "rules") return section;
    if (section.kind === "soul" && soulSize > LIVING_FILE_PROMPT_LIMITS.soul) return { ...section, kind: "rules" };
    const next = used[section.kind] + section.text.length;
    if (next > LIVING_FILE_PROMPT_LIMITS[section.kind]) return { ...section, kind: "rules" };
    used[section.kind] = next;
    return section;
  });
}

function planInstructionSplit(text: string): InstructionSplitPlan {
  const raw = splitSections(text);
  const sections = withinLimits(
    raw.map((section) => ({
      ...section,
      kind: section.heading === null ? "rules" : (classify(section.heading) ?? "rules"),
    })),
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

class LivingFilesFailed extends Schema.TaggedError<LivingFilesFailed>()("LivingFilesFailed", {
  operation: Schema.Literals(["read", "backup", "write", "restore"]),
  cause: Schema.Defect(),
}) {}

const LivingFileNameSchema = Schema.Literals(["SOUL.md", "MEMORY.md", "USER.md"]);

const LivingFilesMarker = Schema.Struct({
  version: Schema.Literals([1, 2]),
  splitAt: Schema.String,
  backup: Schema.NullOr(Schema.String),
  rulesHash: Schema.optional(Schema.String),
  mode: Schema.optional(Schema.Number),
  written: Schema.Array(Schema.Struct({ file: LivingFileNameSchema, text: Schema.String })),
  restoredAt: Schema.NullOr(Schema.String),
  keptEdited: Schema.optional(Schema.Array(LivingFileNameSchema)),
  editedCopy: Schema.optional(Schema.NullOr(Schema.String)),
});
type LivingFilesMarker = typeof LivingFilesMarker.Type;
const decodeMarker = Schema.decodeUnknownEffect(Schema.fromJsonString(LivingFilesMarker));

type InstructionSplitStop = "already" | "no-file" | LearningUnsplitReason;

type InstructionSplitResult =
  | { readonly status: "split"; readonly backup: string; readonly moved: readonly LivingFileKind[] }
  | { readonly status: InstructionSplitStop };

type InstructionRestoreResult =
  | {
      readonly status: "restored";
      readonly keptEdited: readonly LearningLivingFile[];
      readonly editedCopy?: string;
    }
  | { readonly status: "not-split" | "already-restored" };

interface InstructionSplitRecord {
  readonly splitAt: string;
  readonly files: readonly LearningLivingFile[];
  readonly restoredAt: string | null;
  readonly keptEdited: readonly LearningLivingFile[];
  readonly editedCopy: string | null;
}

const locks = new Map<string, Semaphore.Semaphore>();

function lockOf(workspace: string): Semaphore.Semaphore {
  const key = resolve(workspace);
  const known = locks.get(key);
  if (known) return known;
  const lock = Semaphore.makeUnsafe(1);
  locks.set(key, lock);
  return lock;
}

export function withLivingFilesLock<A, E, R>(workspace: string, effect: Effect.Effect<A, E, R>) {
  return lockOf(workspace).withPermits(1)(effect);
}

const io = <A>(operation: LivingFilesFailed["operation"], run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new LivingFilesFailed({ operation, cause }) });

const readOptionalBytes = (operation: LivingFilesFailed["operation"], path: string) =>
  Effect.tryPromise({ try: () => readFile(path), catch: (cause) => cause }).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      isMissingFileError(cause)
        ? Effect.succeed(Option.none<Buffer>())
        : Effect.fail(new LivingFilesFailed({ operation, cause })),
    ),
  );

const entryOf = (path: string) =>
  Effect.tryPromise({ try: () => lstat(path), catch: (cause) => cause }).pipe(
    Effect.map(Option.some),
    Effect.catch((cause) =>
      isMissingFileError(cause)
        ? Effect.succeed(Option.none<Awaited<ReturnType<typeof lstat>>>())
        : Effect.fail(new LivingFilesFailed({ operation: "read", cause })),
    ),
  );

const writable = (path: string) =>
  Effect.promise(() =>
    access(path, constants.W_OK).then(
      () => true,
      () => false,
    ),
  );

const writeText = (operation: LivingFilesFailed["operation"], path: string, text: string | Uint8Array) =>
  writeFileAtomically(path, text, { createDirectory: true }).pipe(
    Effect.mapError((error) => new LivingFilesFailed({ operation, cause: error.cause })),
  );

const writeNew = (operation: LivingFilesFailed["operation"], path: string, text: string | Uint8Array, mode: number) =>
  io(operation, async () => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, text, { flag: "wx", mode });
  });

const hashOf = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

const markerPath = (workspace: string) => join(workspace, STATE_DIRECTORY, MARKER_FILE);
const backupPath = (workspace: string, name: string) => join(workspace, STATE_DIRECTORY, BACKUP_DIRECTORY, name);
const stamp = (at: string) => at.replace(/[:.]/gu, "-");

const readMarker = Effect.fn("LivingFiles.readMarker")(function* (workspace: string) {
  const bytes = yield* readOptionalBytes("read", markerPath(workspace));
  if (Option.isNone(bytes)) return Option.none<LivingFilesMarker>();
  return Option.some(
    yield* decodeMarker(bytes.value.toString("utf8")).pipe(
      Effect.mapError((cause) => new LivingFilesFailed({ operation: "read", cause })),
    ),
  );
});

const writeMarker = (workspace: string, marker: LivingFilesMarker) =>
  writeText("write", markerPath(workspace), `${JSON.stringify(marker, null, 2)}\n`);

const ownerTextOf = Effect.fn("LivingFiles.ownerText")(function* (workspace: string, name: string) {
  const path = join(workspace, name);
  const entry = yield* entryOf(path);
  if (Option.isNone(entry)) return Option.none<string>();
  if (!entry.value.isFile()) return Option.some(name);
  const bytes = yield* readOptionalBytes("read", path);
  if (Option.isNone(bytes)) return Option.none<string>();
  const text = bytes.value.toString("utf8");
  const owned = textOutsideLearnedBlock(text);
  return findLearnedBlock(text).kind === "found" && owned.trim() === "" ? Option.none<string>() : Option.some(owned);
});

const splitStop = Effect.fn("LivingFiles.splitStop")(function* (workspace: string) {
  const marker = yield* readMarker(workspace);
  if (Option.isSome(marker) && marker.value.backup !== null) return "already";
  const sourcePath = join(workspace, SOURCE_FILE);
  const source = yield* entryOf(sourcePath);
  if (Option.isNone(source) || !source.value.isFile() || source.value.size === 0) return "no-file";
  if (source.value.size > AGENT_INSTRUCTIONS_READ_LIMIT) return "too-large";
  if (!(yield* writable(sourcePath)) || !(yield* writable(workspace))) return "read-only";
  for (const name of Object.values(LIVING_FILE_NAMES))
    if (Option.isSome(yield* ownerTextOf(workspace, name))) return "kept-existing";
  if (Option.isNone(marker) || marker.value.rulesHash === undefined) return null;
  const bytes = yield* io("read", () => readFile(sourcePath));
  return hashOf(bytes) === marker.value.rulesHash ? "no-sections" : null;
});

export const unsplitReason = Effect.fn("LivingFiles.unsplitReason")(function* (workspace: string) {
  const stop: InstructionSplitStop | null = yield* splitStop(workspace);
  return stop === "already" || stop === "no-file" ? null : stop;
});

const learnedBlockOf = Effect.fn("LivingFiles.learnedBlock")(function* (path: string) {
  const bytes = yield* readOptionalBytes("read", path);
  if (Option.isNone(bytes)) return null;
  const found = findLearnedBlock(bytes.value.toString("utf8"));
  return found.kind === "found" ? found.block : null;
});

const splitUnlocked = Effect.fn("LivingFiles.split")(function* (workspace: string, now: Date) {
  const stop: InstructionSplitStop | null = yield* splitStop(workspace);
  if (stop !== null) return { status: stop } satisfies InstructionSplitResult;
  const sourcePath = join(workspace, SOURCE_FILE);
  const source = yield* io("read", () => lstat(sourcePath));
  const original = yield* io("read", () => readFile(sourcePath));
  const text = original.toString("utf8");
  const plan = planInstructionSplit(text);
  const splitAt = now.toISOString();
  if (plan.moved.length === 0 || Buffer.from(text, "utf8").compare(original) !== 0) {
    yield* writeMarker(workspace, {
      version: 2,
      splitAt,
      backup: null,
      rulesHash: hashOf(original),
      written: [],
      restoredAt: null,
    });
    return { status: "no-sections" } satisfies InstructionSplitResult;
  }
  const mode = Number(source.mode) & 0o777;
  const backupName = `${SOURCE_FILE}.${stamp(splitAt)}.bak`;
  const backup = backupPath(workspace, backupName);
  yield* writeNew("backup", backup, original, 0o600);
  const copied = yield* io("backup", () => readFile(backup));
  if (copied.compare(original) !== 0)
    return yield* new LivingFilesFailed({
      operation: "backup",
      cause: new Error("The backup differs from AGENTS.md."),
    });
  const written = plan.moved.map((kind) => ({ file: LIVING_FILE_NAMES[kind], text: plan.files[kind] }));
  const created: { readonly path: string; readonly block: string | null }[] = [];
  const apply = Effect.gen(function* () {
    for (const entry of written) {
      const path = join(workspace, entry.file);
      const block = yield* learnedBlockOf(path);
      const content = block === null ? entry.text : (withLearnedBlock(entry.text, block) ?? entry.text);
      created.push({ path, block });
      if (block === null) yield* writeNew("write", path, content, mode);
      else {
        yield* writeText("write", path, content);
        yield* io("write", () => chmod(path, mode));
      }
    }
    yield* writeMarker(workspace, {
      version: 2,
      splitAt,
      backup: backupName,
      rulesHash: hashOf(plan.files.rules),
      mode,
      written,
      restoredAt: null,
    });
    const current = yield* io("read", () => readFile(sourcePath));
    if (current.compare(original) !== 0)
      return yield* new LivingFilesFailed({
        operation: "write",
        cause: new Error("AGENTS.md changed during the split."),
      });
    yield* writeText("write", sourcePath, plan.files.rules);
    yield* io("write", () => chmod(sourcePath, mode));
  });
  yield* apply.pipe(
    Effect.catch((failure) =>
      Effect.gen(function* () {
        logger.warn("Could not split AGENTS.md. Marion Agent puts the original files back.", {
          operation: failure.operation,
          error: failure.cause,
        });
        const current = yield* readOptionalBytes("restore", sourcePath);
        if (Option.isNone(current) || current.value.compare(original) !== 0) {
          yield* writeText("restore", sourcePath, original);
          yield* io("restore", () => chmod(sourcePath, mode));
        }
        for (const entry of created) yield* keepLearnedOnly(entry.path, entry.block);
        yield* io("restore", () => rm(markerPath(workspace), { force: true }));
        return yield* failure;
      }),
    ),
  );
  logger.info("Split AGENTS.md into living files.", { moved: plan.moved });
  return { status: "split", backup, moved: plan.moved } satisfies InstructionSplitResult;
});

export const splitInstructionsFile = (workspace: string, now: Date) =>
  withLivingFilesLock(workspace, splitUnlocked(workspace, now));

const keepLearnedOnly = (path: string, block: string | null) =>
  block === null ? io("restore", () => rm(path, { force: true })) : writeText("restore", path, `${block}\n`);

function joinedText(base: string, sections: readonly string[]): string {
  const eol = base.includes("\r\n") ? "\r\n" : "\n";
  let text = base;
  for (const section of sections) {
    if (text.length > 0 && !text.endsWith("\n")) text += eol;
    if (text.length > 0 && !text.endsWith(`${eol}${eol}`)) text += eol;
    text += section;
  }
  return text;
}

const restoreUnlocked = Effect.fn("LivingFiles.restore")(function* (workspace: string, now: Date) {
  const found = yield* readMarker(workspace);
  if (Option.isNone(found) || found.value.backup === null)
    return { status: "not-split" } satisfies InstructionRestoreResult;
  const marker = found.value;
  if (marker.restoredAt !== null) return { status: "already-restored" } satisfies InstructionRestoreResult;
  const restoredAt = now.toISOString();
  const sourcePath = join(workspace, SOURCE_FILE);
  const backup = yield* io("restore", () => readFile(backupPath(workspace, marker.backup ?? "")));
  const current = yield* readOptionalBytes("restore", sourcePath);
  const keptEdited: LearningLivingFile[] = [];
  const unchanged: { readonly path: string; readonly text: string }[] = [];
  for (const entry of marker.written) {
    const path = join(workspace, entry.file);
    const text = yield* readOptionalBytes("restore", path);
    if (Option.isSome(text) && textOutsideLearnedBlock(text.value.toString("utf8")) !== entry.text)
      keptEdited.push(entry.file);
    else unchanged.push({ path, text: entry.text });
  }
  const edited =
    Option.isSome(current) &&
    current.value.compare(backup) !== 0 &&
    (marker.rulesHash === undefined || hashOf(current.value) !== marker.rulesHash);
  let editedCopy: string | null = null;
  if (edited && Option.isSome(current)) {
    editedCopy = backupPath(workspace, `${SOURCE_FILE}.${stamp(restoredAt)}.edited.bak`);
    yield* writeNew("restore", editedCopy, current.value, 0o600);
    const merged = joinedText(
      current.value.toString("utf8"),
      unchanged.map((entry) => entry.text),
    );
    yield* writeText("restore", sourcePath, merged);
  } else if (Option.isNone(current) || current.value.compare(backup) !== 0)
    yield* writeText("restore", sourcePath, backup);
  if (marker.mode !== undefined) yield* io("restore", () => chmod(sourcePath, marker.mode ?? 0o600));
  for (const entry of unchanged) yield* keepLearnedOnly(entry.path, yield* learnedBlockOf(entry.path));
  yield* writeMarker(workspace, { ...marker, version: 2, restoredAt, keptEdited, editedCopy });
  logger.info("Restored AGENTS.md from the split.", { keptEdited, keptEditedCopy: editedCopy !== null });
  return {
    status: "restored",
    keptEdited,
    ...(editedCopy === null ? {} : { editedCopy }),
  } satisfies InstructionRestoreResult;
});

export const restoreInstructionsFile = (workspace: string, now: Date) =>
  withLivingFilesLock(workspace, restoreUnlocked(workspace, now));

export const readInstructionSplit = Effect.fn("LivingFiles.readSplit")(function* (workspace: string) {
  const marker = yield* readMarker(workspace);
  if (Option.isNone(marker) || marker.value.backup === null) return Option.none<InstructionSplitRecord>();
  return Option.some<InstructionSplitRecord>({
    splitAt: marker.value.splitAt,
    files: marker.value.written.map((entry) => entry.file),
    restoredAt: marker.value.restoredAt,
    keptEdited: marker.value.keptEdited ?? [],
    editedCopy: marker.value.editedCopy ?? null,
  });
});

export interface LivingFileText {
  readonly kind: LivingFileKind;
  readonly fileName: string;
  readonly path: string;
  readonly text: string;
  readonly truncated: boolean;
}

const readStart = (path: string, bytes: number) =>
  io("read", async () => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(bytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, bytes + 1, 0);
      return { text: buffer.subarray(0, Math.min(bytesRead, bytes)).toString("utf8"), more: bytesRead > bytes };
    } finally {
      await handle.close();
    }
  });

const livingFilePath = Effect.fn("LivingFiles.path")(function* (workspace: string, fileName: string) {
  const path = join(workspace, fileName);
  const entry = yield* entryOf(path);
  if (Option.isNone(entry)) return Option.none<string>();
  if (entry.value.isFile()) return Option.some(path);
  if (!entry.value.isSymbolicLink()) return Option.none<string>();
  const root = yield* io("read", () => realpath(workspace));
  const target = yield* io("read", () => realpath(path));
  if (!isPathInside(root, target)) return Option.none<string>();
  const real = yield* entryOf(target);
  return Option.isSome(real) && real.value.isFile() ? Option.some(target) : Option.none<string>();
});

const readLivingFile = Effect.fn("LivingFiles.readOne")(function* (workspace: string, kind: LivingFileKind) {
  const fileName = LIVING_FILE_NAMES[kind];
  const path = yield* livingFilePath(workspace, fileName);
  if (Option.isNone(path)) return Option.none<LivingFileText>();
  const limit = LIVING_FILE_PROMPT_LIMITS[kind];
  const room = limit + (kind === "soul" ? 0 : LEARNED_BLOCK_LIMITS[kind]);
  const read = yield* readStart(path.value, room * LIVING_FILE_READ_BYTES);
  const trimmed = textOutsideLearnedBlock(read.text).trim();
  if (!trimmed) return Option.none<LivingFileText>();
  return Option.some<LivingFileText>({
    kind,
    fileName,
    path: join(workspace, fileName),
    text: trimmed.slice(0, limit),
    truncated: trimmed.length > limit || read.more,
  });
});

export const readLivingFiles = Effect.fn("LivingFiles.read")(function* (workspace: string) {
  const files: LivingFileText[] = [];
  for (const kind of LIVING_KINDS) {
    const file = yield* readLivingFile(workspace, kind).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          logger.warn("Could not read a living file of an agent.", {
            file: LIVING_FILE_NAMES[kind],
            error: failure.cause,
          });
          return Option.none<LivingFileText>();
        }),
      ),
    );
    if (Option.isSome(file)) files.push(file.value);
  }
  return files;
});

interface LearnedFilesResult {
  readonly written: readonly LearningLivingFile[];
  readonly skipped: readonly { readonly file: LearningLivingFile; readonly reason: "damaged" | "not-a-file" }[];
}

const backupOwnerText = Effect.fn("LivingFiles.backupOwnerText")(function* (
  workspace: string,
  file: LearningLivingFile,
  bytes: Uint8Array,
) {
  const path = backupPath(workspace, `${file}.${hashOf(bytes).slice(0, 16)}.bak`);
  if (Option.isSome(yield* entryOf(path))) return;
  yield* writeNew("backup", path, bytes, 0o600);
  const copied = yield* io("backup", () => readFile(path));
  if (copied.compare(bytes) !== 0)
    return yield* new LivingFilesFailed({
      operation: "backup",
      cause: new Error(`The backup differs from ${file}.`),
    });
});

const writeLearnedUnlocked = Effect.fn("LivingFiles.writeLearned")(function* (
  workspace: string,
  items: readonly LearnedFileItem[],
) {
  const written: LearningLivingFile[] = [];
  const skipped: LearnedFilesResult["skipped"][number][] = [];
  const folder = yield* entryOf(workspace);
  if (Option.isNone(folder)) return { written, skipped } satisfies LearnedFilesResult;
  for (const kind of LEARNED_FILE_KINDS) {
    const file = LIVING_FILE_NAMES[kind];
    const path = join(workspace, file);
    const block = learnedBlock(kind, items);
    const entry = yield* entryOf(path);
    if (Option.isNone(entry)) {
      if (block === null) continue;
      yield* writeNew("write", path, `${block}\n`, 0o600);
      written.push(file);
      continue;
    }
    if (!entry.value.isFile()) {
      if (block !== null) skipped.push({ file, reason: "not-a-file" });
      continue;
    }
    const original = yield* io("read", () => readFile(path));
    const text = original.toString("utf8");
    if (Buffer.from(text, "utf8").compare(original) !== 0) {
      if (block !== null) skipped.push({ file, reason: "not-a-file" });
      continue;
    }
    const next = withLearnedBlock(text, block);
    if (next === null) {
      skipped.push({ file, reason: "damaged" });
      continue;
    }
    if (next === text) continue;
    const owned = textOutsideLearnedBlock(text);
    const found = findLearnedBlock(text).kind === "found";
    if (!found && owned !== "") yield* backupOwnerText(workspace, file, original);
    const current = yield* io("read", () => readFile(path));
    if (current.compare(original) !== 0)
      return yield* new LivingFilesFailed({ operation: "write", cause: new Error(`${file} changed during the save.`) });
    if (next === "" && found) yield* io("write", () => rm(path, { force: true }));
    else {
      yield* writeText("write", path, next);
      yield* io("write", () => chmod(path, Number(entry.value.mode) & 0o777));
    }
    written.push(file);
  }
  return { written, skipped } satisfies LearnedFilesResult;
});

export const writeLearnedFiles = (workspace: string, items: readonly LearnedFileItem[]) =>
  withLivingFilesLock(workspace, writeLearnedUnlocked(workspace, items));
