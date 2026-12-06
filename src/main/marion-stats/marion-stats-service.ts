import { access, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  AvatarColor,
  MarionStatsAgentDetail,
  MarionStatsAgentInput,
  MarionStatsImportResult,
  MarionStatsImportSource,
  MarionStatsInput,
  MarionStatsSummary,
  MarionStatsWrapped,
  MarionStatsWrappedInput,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect, Schema } from "effect";
import { writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { computeMarionAgentDetail, computeMarionWrapped } from "../../backend/marion-stats/marion-stats-detail";
import {
  decodeMarionStatsExport,
  MARION_STATS_EXPORT_FILE_LIMIT_BYTES,
  type MarionStatsExport,
} from "../../backend/marion-stats/marion-stats-export";
import { type LocalStatsAgent, marionStatsRecords } from "../../backend/marion-stats/marion-stats-records";
import type { LocalStatsScope, MarionStatsStore } from "../../backend/marion-stats/marion-stats-store";
import { computeMarionStats } from "../../backend/marion-stats/marion-stats-summary";
import { OldStatsDatabaseError, readOldMarionStats } from "./old-stats-reader";

class MarionStatsFailure extends Schema.TaggedError<MarionStatsFailure>()("MarionStatsFailure", {
  cause: Schema.Defect(),
}) {}

export interface MarionStatsServiceOptions {
  store: MarionStatsStore;
  agents: () => Effect.Effect<readonly LocalStatsAgent[], MarionStatsFailure>;
  linkedAgentId: (sourceId: string) => string | null;
  avatarColor: (color: string | null) => AvatarColor | null;
  downloadsDirectory: () => string;
  now?: () => Date;
}

const DAY_MS = 86_400_000;
const WRAPPED_DAY_MARGIN = 2;

function dayEdge(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString();
}

const fail = (message: string) => new MarionStatsFailure({ cause: new Error(message) });

function isExportFile(path: string): boolean {
  return path.toLowerCase().endsWith(".json");
}

function exportFileBase(date: Date): string {
  return `Marion Agent stats ${date.toISOString().slice(0, 10)}`;
}

const exists = (path: string) =>
  Effect.promise(() =>
    access(path).then(
      () => true,
      () => false,
    ),
  );

export class MarionStatsService {
  readonly #options: MarionStatsServiceOptions;

  constructor(options: MarionStatsServiceOptions) {
    this.#options = options;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  readonly #readExport = Effect.fn("MarionStatsService.readExport")(function* (path: string) {
    const size = yield* Effect.tryPromise({
      try: () => stat(path).then((info) => info.size),
      catch: () => fail(sourceText("error.import.statsUnreadable")),
    });
    if (size > MARION_STATS_EXPORT_FILE_LIMIT_BYTES)
      return yield* fail(
        sourceText("error.import.statsTooLarge", { limit: MARION_STATS_EXPORT_FILE_LIMIT_BYTES / 1024 / 1024 }),
      );
    const contents = yield* Effect.tryPromise({
      try: () => readFile(path, "utf8"),
      catch: () => fail(sourceText("error.import.statsUnreadable")),
    });
    const parsed = yield* Effect.try({
      try: (): unknown => JSON.parse(contents.startsWith("﻿") ? contents.slice(1) : contents),
      catch: () => fail(sourceText("error.import.statsInvalid")),
    });
    return yield* decodeMarionStatsExport(parsed).pipe(
      Effect.mapError(() => fail(sourceText("error.import.statsInvalid"))),
    );
  });

  readonly #readDatabase = Effect.fn("MarionStatsService.readDatabase")(function* (
    this: MarionStatsService,
    path: string,
  ) {
    const exportedAt = this.#now();
    return yield* Effect.try({
      try: () => readOldMarionStats(path, exportedAt),
      catch: (cause) =>
        cause instanceof OldStatsDatabaseError && cause.reason === "not-marion"
          ? fail(sourceText("error.import.statsNotMarion"))
          : fail(sourceText("error.import.statsUnreadable")),
    });
  });

  readonly #saveDownload = Effect.fn("MarionStatsService.saveDownload")(function* (
    this: MarionStatsService,
    exported: MarionStatsExport,
  ) {
    const directory = this.#options.downloadsDirectory();
    const base = exportFileBase(this.#now());
    let name = `${base}.json`;
    for (let index = 2; yield* exists(join(directory, name)); index++) name = `${base} (${index}).json`;
    const target = join(directory, name);
    return yield* writeJsonFileAtomically(target, exported).pipe(
      Effect.as<string | null>(target),
      Effect.catch(() => Effect.succeed(null)),
    );
  });

  readonly importFile = Effect.fn("MarionStatsService.importFile")(function* (this: MarionStatsService, path: string) {
    const source: MarionStatsImportSource = isExportFile(path) ? "export" : "database";
    const exported = source === "export" ? yield* this.#readExport(path) : yield* this.#readDatabase(path);
    const importedAt = this.#now().toISOString();
    const outcome = yield* Effect.try({
      try: () => this.#options.store.importStats(exported, importedAt),
      catch: () => fail(sourceText("error.import.statsSaveFailed")),
    });
    const downloadFile = source === "database" ? yield* this.#saveDownload(exported) : null;
    const linkedAgentId = this.#options.linkedAgentId;
    const result: MarionStatsImportResult = {
      source,
      fileName: basename(path).slice(0, 200),
      exportedAt: exported.exportedAt,
      read: outcome.read,
      added: outcome.added,
      linkedAgents: exported.agents.filter((agent) => linkedAgentId(agent.id) !== null).length,
      downloadFile,
    };
    return result;
  });

  readonly #records = Effect.fn("MarionStatsService.records")(function* (
    this: MarionStatsService,
    scope: LocalStatsScope = {},
  ) {
    const agents = yield* this.#options.agents();
    const store = this.#options.store;
    const rows = yield* Effect.try({
      try: () => ({ imported: store.readImported(), local: store.readLocal(scope) }),
      catch: (cause) => new MarionStatsFailure({ cause }),
    });
    return marionStatsRecords({
      ...rows,
      agents,
      linkedAgentId: this.#options.linkedAgentId,
      avatarColor: this.#options.avatarColor,
    });
  });

  readonly summary = Effect.fn("MarionStatsService.summary")(function* (
    this: MarionStatsService,
    input: MarionStatsInput,
  ) {
    const records = yield* this.#records();
    const summary: MarionStatsSummary = computeMarionStats(records, {
      range: input.range,
      timeZone: input.timeZone,
      now: this.#now().getTime(),
    });
    return summary;
  });

  readonly agentDetail = Effect.fn("MarionStatsService.agentDetail")(function* (
    this: MarionStatsService,
    input: MarionStatsAgentInput,
  ) {
    const records = yield* this.#records({ agentId: input.key });
    const detail: MarionStatsAgentDetail = computeMarionAgentDetail(records, input.key, {
      range: input.range,
      timeZone: input.timeZone,
      now: this.#now().getTime(),
    });
    return detail;
  });

  readonly wrapped = Effect.fn("MarionStatsService.wrapped")(function* (
    this: MarionStatsService,
    input: MarionStatsWrappedInput,
  ) {
    const records = yield* this.#records({
      from: dayEdge(input.from, -WRAPPED_DAY_MARGIN),
      to: dayEdge(input.to, WRAPPED_DAY_MARGIN + 1),
    });
    const wrapped: MarionStatsWrapped = computeMarionWrapped(records, {
      ...input,
      now: this.#now().getTime(),
    });
    return wrapped;
  });
}
