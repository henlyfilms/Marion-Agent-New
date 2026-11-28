import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  type ApplyMarionImportInput,
  MARION_IMPORT_FILE_LIMIT_BYTES,
  MARION_IMPORT_LIMITS,
  MARION_IMPORT_NORMALIZATIONS,
  type MarionImportNormalizationId,
  type MarionImportPreview,
  type MarionImportResult,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import { writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { type MarionBotsExport, MarionExportParseError, parseMarionBotsExport } from "./bots-export-parser";
import { applyMarionImport, type MarionImportOutcome, type MarionImportTargets } from "./import-apply";
import type { MarionLedger } from "./import-ledger";
import { type MarionImportPlan, type PlannedStep, planMarionImport } from "./import-plan";

export const MARION_IMPORT_REPORT_DIRECTORY = "import-reports";

export class MarionImportFailure extends Schema.TaggedError<MarionImportFailure>()("MarionImportFailure", {
  cause: Schema.Defect(),
}) {}

export interface MarionImportServiceOptions {
  targets: MarionImportTargets;
  ledger: MarionLedger;
  localIds: () => Effect.Effect<ReadonlySet<string>, MarionImportFailure>;
  timezone: () => string;
  reportDirectory: string;
  now?: () => Date;
}

interface Staged {
  token: string;
  fileName: string;
  exported: MarionBotsExport;
}

const fail = (message: string) => new MarionImportFailure({ cause: new Error(message) });

function stepReport(step: PlannedStep<unknown>) {
  return { key: step.key, action: step.action, reason: step.reason };
}

function planReport(plan: MarionImportPlan) {
  return {
    exportedAt: plan.exportedAt,
    counts: plan.counts,
    archivedAgents: plan.archivedAgents,
    modelDefaults: plan.modelDefaults ? stepReport(plan.modelDefaults) : null,
    universalMemories: plan.universalMemories.map(stepReport),
    universalSkills: plan.universalSkills.map((step) => ({ ...stepReport(step), name: step.payload.name })),
    agents: plan.agents.map((agent) => ({
      ...stepReport(agent.profile),
      sourceName: agent.sourceName,
      name: agent.profile.payload.name,
      title: agent.profile.payload.title,
      runtime: agent.profile.payload.runtime,
      memories: agent.memories.map((step) => ({
        ...stepReport(step),
        source: step.payload.source,
        createdAt: step.payload.createdAt,
        part: step.payload.part,
      })),
      skills: agent.skills.map((step) => ({ ...stepReport(step), name: step.payload.name })),
      routines: agent.routines.map((step) => ({
        ...stepReport(step),
        name: step.payload.name,
        active: step.payload.active,
        schedule: step.payload.expression,
        timezone: step.payload.timezone,
      })),
      duplicates: agent.duplicates,
    })),
    normalizations: plan.normalizations,
    warnings: plan.warnings,
  };
}

interface ReportBody {
  plan: ReturnType<typeof planReport>;
  chosen?: readonly MarionImportNormalizationId[];
  outcome?: MarionImportOutcome;
}

function limitedWarnings(warnings: readonly string[]): string[] {
  return warnings.slice(0, MARION_IMPORT_LIMITS.warnings).map((text) => text.slice(0, MARION_IMPORT_LIMITS.text));
}

export class MarionImportService {
  #staged: Staged | null = null;
  readonly #options: MarionImportServiceOptions;

  constructor(options: MarionImportServiceOptions) {
    this.#options = options;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  #plan(exported: MarionBotsExport, normalizations: ReadonlySet<MarionImportNormalizationId>) {
    return this.#options.localIds().pipe(
      Effect.map((localIds) =>
        planMarionImport(exported, {
          ledger: this.#options.ledger.entries(),
          localIds,
          normalizations,
          timezone: this.#options.timezone(),
        }),
      ),
    );
  }

  #writeReport(kind: "dry-run" | "apply", fileName: string, body: ReportBody) {
    const createdAt = this.#now().toISOString();
    const reportFile = `marion-${kind}-${createdAt.replace(/[:.]/gu, "-")}.json`;
    return writeJsonFileAtomically(
      join(this.#options.reportDirectory, reportFile),
      { version: 1, kind, createdAt, fileName, ...body },
      { createDirectory: true },
    ).pipe(
      Effect.mapError((error) => new MarionImportFailure({ cause: error.cause })),
      Effect.as(reportFile),
    );
  }

  readonly stage = Effect.fn("MarionImportService.stage")(function* (this: MarionImportService, path: string) {
    this.#staged = null;
    if (!path.toLowerCase().endsWith(".md")) return yield* fail(sourceText("error.import.marionNotMarkdown"));
    const size = yield* Effect.tryPromise({
      try: () => stat(path).then((info) => info.size),
      catch: () => fail(sourceText("error.import.marionReadFailed")),
    });
    if (size > MARION_IMPORT_FILE_LIMIT_BYTES)
      return yield* fail(
        sourceText("error.import.marionTooLarge", { limit: MARION_IMPORT_FILE_LIMIT_BYTES / 1024 / 1024 }),
      );
    const markdown = yield* Effect.tryPromise({
      try: () => readFile(path, "utf8"),
      catch: () => fail(sourceText("error.import.marionReadFailed")),
    });
    const exported = yield* Effect.try({
      try: () => parseMarionBotsExport(markdown),
      catch: (cause) =>
        cause instanceof MarionExportParseError
          ? fail(sourceText("error.import.marionInvalid", { line: cause.line, reason: cause.reason }))
          : fail(sourceText("error.import.marionInvalid", { line: 0, reason: String(cause) })),
    });
    const fileName = basename(path).slice(0, MARION_IMPORT_LIMITS.name);
    const plan = yield* this.#plan(exported, new Set(MARION_IMPORT_NORMALIZATIONS));
    const reportFile = yield* this.#writeReport("dry-run", fileName, { plan: planReport(plan) });
    const staged: Staged = { token: randomUUID(), fileName, exported };
    this.#staged = staged;
    return this.#preview(staged, plan, reportFile);
  });

  #preview(staged: Staged, plan: MarionImportPlan, reportFile: string): MarionImportPreview {
    return {
      token: staged.token,
      fileName: staged.fileName,
      exportedAt: plan.exportedAt,
      agents: plan.agents.slice(0, MARION_IMPORT_LIMITS.agents).map((agent) => ({
        sourceId: agent.profile.sourceId,
        name: agent.sourceName.slice(0, MARION_IMPORT_LIMITS.name),
        action: agent.profile.action,
        memories: agent.memories.length,
        skills: agent.skills.length,
        routines: agent.routines.length,
        duplicates: agent.duplicates.length,
      })),
      universalMemories: plan.universalMemories.length,
      universalSkills: plan.universalSkills.length,
      archivedAgents: plan.archivedAgents,
      counts: plan.counts,
      normalizations: plan.normalizations.map((normalization) => ({
        id: normalization.id,
        changes: normalization.changes.slice(0, MARION_IMPORT_LIMITS.changes).map((change) => ({
          subject: change.subject.slice(0, MARION_IMPORT_LIMITS.name),
          from: change.from.slice(0, MARION_IMPORT_LIMITS.name),
          to: change.to.slice(0, MARION_IMPORT_LIMITS.name),
        })),
      })),
      warnings: limitedWarnings(plan.warnings),
      reportFile,
    };
  }

  discard(token: string): Effect.Effect<void> {
    return Effect.sync(() => {
      if (this.#staged?.token === token) this.#staged = null;
    });
  }

  readonly apply = Effect.fn("MarionImportService.apply")(function* (
    this: MarionImportService,
    input: ApplyMarionImportInput,
  ) {
    const staged = this.#staged;
    if (!staged || staged.token !== input.token) return yield* fail(sourceText("error.import.marionClosed"));
    const plan = yield* this.#plan(staged.exported, new Set(input.normalizations));
    const outcome: MarionImportOutcome = yield* applyMarionImport(plan, this.#options.targets, this.#options.ledger);
    if (outcome.status === "done") this.#staged = null;
    const reportFile = yield* this.#writeReport("apply", staged.fileName, {
      chosen: input.normalizations,
      outcome,
      plan: planReport(plan),
    });
    const result: MarionImportResult = {
      status: outcome.status,
      counts: outcome.counts,
      warnings: limitedWarnings(plan.warnings),
      failure: outcome.failure,
      reportFile,
    };
    return result;
  });
}
