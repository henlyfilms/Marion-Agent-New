import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentSummary } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import {
  handedOverRoutines,
  restoreHomeRows,
  restoreWorkflowPlaces,
  type WorkflowPlace,
  workflowPlaces,
} from "../../backend/agent-move/agent-rows";
import { upgradePackedRows } from "../../backend/agent-move/agent-rows-upgrade";
import type { AgentService } from "../../backend/agent-service";
import { databaseRow, requiredStringColumn } from "../../backend/database/database-rows";
import { runCauseEffect } from "../../backend/effect-boundary";
import { LATEST_SCHEMA_VERSION } from "../../backend/marion-database-schema";
import { realFiles } from "../../backend/real-files";
import { removeTree } from "../../backend/remove-tree";
import { PreferenceStore } from "../preference-file";
import {
  type BotHome,
  type BotManifest,
  changedSince,
  copyTree,
  describeFiles,
  digestFile,
  exists,
  FILES_FOLDER,
  filesDiffer,
  flushFolder,
  flushTree,
  liveFiles,
  movedPaths,
  packFiles,
  placeFiles,
  putWorkspaceAside,
  ROWS_FILE,
  readManifest,
  sizeOf,
  writeManifest,
} from "./bot-package";
import { contentMark, losesWork } from "./copy-continuity";

const { mkdir, readdir, rename, statfs } = realFiles.promises;

const logger = createMarionLogger("move-station");

export const MOVES_FOLDER = "bot-moves";
const STATE_FILE = "state-v1.json";
const SPARE_BYTES = 1024 ** 3;

export type MoveStep = "packed" | "released" | "leaving" | "received" | "restoring" | "adopted";

export interface MoveRequest {
  agentId: string;
  moveId: string;
  computerId: string;
}

export interface StationMove extends MoveRequest {
  step: MoveStep;
}

export interface ChannelPlace {
  channelId: string;
  title: string;
  lead: boolean;
}

export interface AwayBot {
  agentId: string;
  computerId: string;
  name: string;
  syncedAt: string;
  fingerprint: string;
  contentMark: string | null;
  left: boolean;
  keepsKeys: boolean;
  autoApprove: boolean | null;
  channels: ChannelPlace[];
  workflows: WorkflowPlace[];
}

interface StationState {
  version: 1;
  moves: StationMove[];
  away: AwayBot[];
  hops: Record<string, number>;
  keysMissing: string[];
}

export interface BotKey {
  name: string;
  value: string;
}

export interface BotBelongings {
  keys: BotKey[];
  complete: boolean;
  autoApprove: boolean | null;
}

export interface BotSurvey {
  agentId: string;
  name: string;
  provider: string;
  channels: string[];
  workflows: string[];
  routines: string[];
  folders: string[];
}

export interface ReportedBot {
  agentId: string;
  name: string;
  fingerprint: string;
  hop: number;
}

export interface StationReport {
  schemaVersion: number;
  moves: StationMove[];
  away: AwayBot[];
  hops: Record<string, number>;
  bots: ReportedBot[];
}

export type MovableBot = Pick<AgentSummary, "id" | "name" | "provider" | "additionalFolders">;

export interface MovableBots
  extends Pick<
    AgentService,
    | "holdAgentForMove"
    | "holdAgentForCopy"
    | "flushMovedAgent"
    | "movedAgentSettled"
    | "keepAgentStillForMove"
    | "releaseAgentFromMove"
    | "agentMoveFingerprint"
    | "agentMoveMark"
    | "packAgentForMove"
    | "checkMovedAgent"
    | "adoptMovedLearning"
  > {
  listAgents: () => readonly MovableBot[];
  adoptMovedAgent: (input: Parameters<AgentService["adoptMovedAgent"]>[0]) => void;
  removeMovedAgent: (agentId: string, packPath: string) => Promise<void>;
  channelPlaces: (agentId: string) => ChannelPlace[];
  rejoinChannel: (place: ChannelPlace, agentId: string) => void;
}

export interface MoveStationOptions {
  home: () => BotHome;
  service: MovableBots;
  connection: () => DatabaseSync;
  providerHome: (provider: "claude" | "codex", accountId: string | null) => string;
  hasAccount: (accountId: string) => boolean;
  hasBrowserProfile: (profileId: string) => boolean;
  belongings: (agentId: string) => Promise<BotBelongings>;
  giveBelongings: (agent: Pick<MovableBot, "id" | "name">, belongings: BotBelongings) => Promise<void>;
  changed: () => void;
}

const HOME_FIELDS = [
  "additionalFolders",
  "excludedFolders",
  "providerAccountId",
  "pinnedAccountId",
  "browserProfileId",
  "pendingRuntime",
] as const;

const STEPS: readonly MoveStep[] = ["packed", "released", "leaving", "received", "restoring", "adopted"];

function decodeMove(value: unknown): StationMove | null {
  if (!isDynamicRecord(value)) return null;
  const { agentId, moveId, computerId } = value;
  if (typeof agentId !== "string" || typeof moveId !== "string" || typeof computerId !== "string") return null;
  const step = STEPS.find((candidate) => candidate === value.step);
  return step ? { agentId, moveId, computerId, step } : null;
}

function decodeHops(value: unknown): Record<string, number> {
  if (!isDynamicRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, number] => Number.isSafeInteger(entry[1])),
  );
}

function decodeChannel(value: unknown): ChannelPlace | null {
  if (!isDynamicRecord(value) || typeof value.channelId !== "string" || typeof value.title !== "string") return null;
  return { channelId: value.channelId, title: value.title, lead: value.lead === true };
}

function decodeWorkflow(value: unknown): WorkflowPlace | null {
  if (!isDynamicRecord(value)) return null;
  const { workflowId, nodeId, title } = value;
  if (typeof workflowId !== "string" || typeof nodeId !== "string" || typeof title !== "string") return null;
  return { workflowId, nodeId, title };
}

export function decodeAway(value: unknown): AwayBot | null {
  if (
    !isDynamicRecord(value) ||
    typeof value.agentId !== "string" ||
    typeof value.computerId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.syncedAt !== "string" ||
    typeof value.fingerprint !== "string" ||
    !Array.isArray(value.channels) ||
    !Array.isArray(value.workflows)
  )
    return null;
  return {
    agentId: value.agentId,
    computerId: value.computerId,
    name: value.name,
    syncedAt: value.syncedAt,
    fingerprint: value.fingerprint,
    contentMark: typeof value.contentMark === "string" ? value.contentMark : null,
    left: value.left === true,
    keepsKeys: value.keepsKeys === true,
    autoApprove: typeof value.autoApprove === "boolean" ? value.autoApprove : null,
    channels: value.channels.map(decodeChannel).filter((place) => place !== null),
    workflows: value.workflows.map(decodeWorkflow).filter((place) => place !== null),
  };
}

function decodeState(value: unknown): StationState | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.moves) || !Array.isArray(value.away))
    return null;
  return {
    version: 1,
    moves: value.moves.map(decodeMove).filter((move) => move !== null),
    away: value.away.map(decodeAway).filter((bot) => bot !== null),
    hops: decodeHops(value.hops),
    keysMissing: Array.isArray(value.keysMissing)
      ? value.keysMissing.filter((id): id is string => typeof id === "string")
      : [],
  };
}

export function decodeStationReport(value: unknown): StationReport {
  if (
    !isDynamicRecord(value) ||
    typeof value.schemaVersion !== "number" ||
    !Array.isArray(value.moves) ||
    !Array.isArray(value.away) ||
    !Array.isArray(value.bots)
  )
    throw new Error("The other computer sent a list of bots that is not valid.");
  return {
    schemaVersion: value.schemaVersion,
    moves: value.moves.map(decodeMove).filter((move) => move !== null),
    away: value.away.map(decodeAway).filter((bot) => bot !== null),
    hops: decodeHops(value.hops),
    bots: value.bots.flatMap((bot) =>
      isDynamicRecord(bot) &&
      typeof bot.agentId === "string" &&
      typeof bot.name === "string" &&
      typeof bot.fingerprint === "string" &&
      typeof bot.hop === "number"
        ? [{ agentId: bot.agentId, name: bot.name, fingerprint: bot.fingerprint, hop: bot.hop }]
        : [],
    ),
  };
}

export function decodeBelongings(value: unknown): BotBelongings {
  if (!isDynamicRecord(value) || !Array.isArray(value.keys))
    throw new Error("The other computer sent keys that are not valid.");
  return {
    complete: value.complete === true,
    autoApprove: typeof value.autoApprove === "boolean" ? value.autoApprove : null,
    keys: value.keys.flatMap((key) =>
      isDynamicRecord(key) && typeof key.name === "string" && typeof key.value === "string"
        ? [{ name: key.name, value: key.value }]
        : [],
    ),
  };
}

export class MoveStation {
  readonly #options: MoveStationOptions;
  readonly #store: PreferenceStore<StationState>;
  readonly #root: string;
  readonly #opened = Promise.withResolvers<void>();
  readonly #started = Promise.withResolvers<void>();
  #work: Promise<unknown> = this.#opened.promise;

  constructor(options: MoveStationOptions) {
    this.#options = options;
    this.#root = join(options.home().userData, MOVES_FOLDER);
    this.#store = new PreferenceStore({
      path: join(this.#root, STATE_FILE),
      defaultValue: { version: 1, moves: [], away: [], hops: {}, keysMissing: [] },
      decode: decodeState,
    });
  }

  async load(): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    await runCauseEffect(this.#store.load());
    for (const { agentId, step } of this.#store.get().moves)
      if (step === "released" || step === "leaving") this.#options.service.keepAgentStillForMove(agentId);
    for (const move of this.#store.get().moves.filter(({ step }) => step === "packed")) await this.#forgetMove(move);
    for (const { agentId } of this.#store.get().away) {
      const away = this.folder("away", agentId);
      const previous = `${away}.previous`;
      if (!(await exists(away)) && (await exists(previous))) await rename(previous, away);
    }
    const moving = new Set(this.#store.get().moves.map(({ agentId }) => agentId));
    for (const kind of ["outgoing", "incoming", "away"] as const) {
      const folder = join(this.#root, kind);
      const names = (await exists(folder)) ? await readdir(folder) : [];
      for (const name of names)
        if (name.endsWith(".partial") || name.includes(".fresh") || (kind !== "away" && !moving.has(name)))
          await this.#remove(join(folder, name));
    }
  }

  resume(): Promise<void> {
    return this.#serial(async () => {
      for (const move of this.#store.get().moves)
        if (move.step === "leaving" || move.step === "restoring")
          await (move.step === "leaving" ? this.#leave(move) : this.#restore(move)).catch((error: unknown) =>
            logger.error("A stopped move could not be completed on this computer.", toLogValue(error)),
          );
    });
  }

  open(): void {
    void this.resume();
    this.#opened.resolve();
  }

  started(): void {
    this.#started.resolve();
  }

  folder(kind: "outgoing" | "incoming" | "away" | "home", agentId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(agentId)) throw new Error("The id of this bot is not valid.");
    return join(this.#root, kind, agentId);
  }

  away(): AwayBot[] {
    return this.#store.get().away;
  }

  livesElsewhere(agentId: string): boolean {
    return this.away().some((bot) => bot.agentId === agentId) && !this.#listed(agentId);
  }

  livesHere(agentId: string): boolean {
    return this.#listed(agentId) && !this.#move(agentId);
  }

  moving(agentId: string): boolean {
    return this.#move(agentId) !== undefined;
  }

  held(): AwayBot[] {
    const { moves, away } = this.#store.get();
    return away.filter(({ agentId }) => moves.some((move) => move.agentId === agentId && move.step === "released"));
  }

  report(): Promise<StationReport> {
    return this.#serial(async () => {
      const { moves, away, hops } = this.#store.get();
      return {
        schemaVersion: LATEST_SCHEMA_VERSION,
        moves,
        away,
        hops,
        bots: this.#options.service.listAgents().map(({ id, name }) => ({
          agentId: id,
          name,
          fingerprint: this.#options.service.agentMoveFingerprint(id),
          hop: hops[id] ?? 0,
        })),
      };
    });
  }

  survey(agentId: string): BotSurvey {
    const agent = this.#agent(agentId);
    const db = this.#options.connection();
    return {
      agentId,
      name: agent.name,
      provider: agent.provider,
      channels: this.#options.service.channelPlaces(agentId).map(({ title }) => title),
      workflows: [...new Set(workflowPlaces(db, agentId).map(({ title }) => title))],
      routines: handedOverRoutines(db, agentId),
      folders: agent.additionalFolders ?? [],
    };
  }

  belongings(agentId: string): Promise<BotBelongings> {
    return this.#serial(() => this.#belongings(agentId));
  }

  contentMark(agentId: string): Promise<string> {
    return this.#serial(async () => {
      this.#agent(agentId);
      return contentMark(agentId, this.#options.home(), this.#options.service.agentMoveMark(agentId));
    });
  }

  async pack(request: MoveRequest, purpose: "move" | "copy"): Promise<BotManifest> {
    if (purpose === "move") await this.#started.promise;
    return this.#serial(async () => {
      const { agentId } = request;
      const { service } = this.#options;
      const agent = this.#agent(agentId);
      if (this.#move(agentId)) throw new Error(sourceText("error.agent.moveRunning", { name: agent.name }));
      if (purpose === "move") service.holdAgentForMove(agentId);
      else service.holdAgentForCopy(agentId);
      let kept = false;
      try {
        if (purpose === "move") await this.#setMove({ ...request, step: "packed" });
        const manifest = await this.#pack(request, agent);
        if (purpose === "move" && service.agentMoveFingerprint(agentId) !== manifest.fingerprint)
          throw new Error(sourceText("error.agent.moveChanged", { name: agent.name }));
        kept = true;
        return manifest;
      } finally {
        if (purpose === "copy") service.releaseAgentFromMove(agentId);
        if (!kept) {
          if (purpose === "move") await this.#forgetMove(request);
          await this.#remove(this.folder("outgoing", agentId));
        }
      }
    });
  }

  receive(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const { service } = this.#options;
      const folder = this.folder("incoming", agentId);
      const manifest = await readManifest(folder);
      if (manifest.agentId !== agentId || manifest.moveId !== moveId)
        throw new Error(sourceText("error.agent.moveLost"));
      if (manifest.schemaVersion !== LATEST_SCHEMA_VERSION) throw new Error(sourceText("error.agent.moveVersions"));
      await this.#requireSpace(manifest.files.reduce((total, file) => total + file.size, 0));
      const damaged = await this.#damaged(folder, manifest);
      if (damaged !== null) throw new Error(sourceText("error.agent.moveDamaged", { file: damaged }));
      service.checkMovedAgent(agentId, join(folder, ROWS_FILE), movedPaths(manifest, this.#options.home()));
      await flushTree(folder);
      await this.#setMove({ ...request, step: "received" });
    });
  }

  release(request: MoveRequest): Promise<BotBelongings> {
    return this.#serial(async () => {
      const { agentId, moveId, computerId } = request;
      const { service } = this.#options;
      const move = this.#move(agentId);
      if (move?.moveId !== moveId) throw new Error(sourceText("error.agent.moveLost"));
      const agent = this.#agent(agentId);
      const belongings = await this.#belongings(agentId);
      if (move.step === "released") return belongings;
      if (move.step !== "packed") throw new Error(sourceText("error.agent.moveLost"));
      const outgoing = this.folder("outgoing", agentId);
      const manifest = await readManifest(outgoing);
      const live = await liveFiles(join(outgoing, ROWS_FILE), agentId, this.#options.home());
      const changed = await changedSince(outgoing, live);
      if (changed !== null) logger.info("A file changed during a move.", { file: changed });
      await flushTree(outgoing);
      if (changed !== null || service.agentMoveFingerprint(agentId) !== manifest.fingerprint)
        throw new Error(sourceText("error.agent.moveChanged", { name: agent.name }));
      const left: AwayBot = {
        agentId,
        computerId,
        name: agent.name,
        syncedAt: manifest.packedAt,
        fingerprint: manifest.fingerprint,
        contentMark: null,
        left: true,
        keepsKeys: false,
        autoApprove: belongings.autoApprove,
        channels: service.channelPlaces(agentId),
        workflows: workflowPlaces(this.#options.connection(), agentId),
      };
      await this.#update((state) => ({
        ...state,
        moves: withMove(state.moves, { ...request, step: "released" }),
        away: withAway(state.away, left),
      }));
      return belongings;
    });
  }

  adopt(request: MoveRequest, belongings: BotBelongings): Promise<void> {
    return this.#serial(async () => {
      const move = this.#move(request.agentId);
      if (move?.moveId !== request.moveId) throw new Error(sourceText("error.agent.moveLost"));
      if (move.step === "adopted" && this.#listed(request.agentId)) return;
      if (move.step !== "received" && move.step !== "adopted") throw new Error(sourceText("error.agent.moveLost"));
      await this.#adopt(request, belongings);
    });
  }

  finish(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const move = this.#move(agentId);
      if (!move) return;
      if (move.moveId !== moveId || (move.step !== "released" && move.step !== "leaving"))
        throw new Error(sourceText("error.agent.moveLost"));
      await this.#leave(move);
    });
  }

  settle(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const move = this.#move(request.agentId);
      if (move?.moveId !== request.moveId) return;
      if (move.step === "adopted" || (move.step === "received" && this.#listed(move.agentId)))
        await this.#forgetMove(move);
    });
  }

  cancel(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const move = this.#move(agentId);
      if (!move) await this.#remove(this.folder("incoming", agentId));
      if (move?.moveId !== moveId || move.step === "adopted" || move.step === "restoring") return;
      if (move.step === "leaving" || (move.step === "received" && this.#listed(agentId)))
        throw new Error(sourceText("error.agent.moveArrived"));
      if (move.step === "released") await this.#dropAway(agentId);
      await this.#forgetMove(move);
    });
  }

  keepHere(agentId: string): Promise<void> {
    return this.#serial(async () => {
      const move = this.#move(agentId);
      if (move?.step !== "released") return;
      await this.#update((state) => ({
        ...state,
        hops: { ...state.hops, [agentId]: (state.hops[agentId] ?? 0) + 2 },
      }));
      await this.#dropAway(agentId);
      await this.#forgetMove(move);
    });
  }

  setAside(agentId: string): Promise<void> {
    return this.#serial(async () => {
      await this.#keepAside(agentId, this.folder("away", agentId));
      await this.#dropAway(agentId);
    });
  }

  keepOldCopy(agentId: string): Promise<void> {
    return this.#serial(async () => {
      await mkdir(this.#aside(), { recursive: true, mode: 0o700 });
      await copyTree(this.folder("away", agentId), join(this.#aside(), `${agentId}-${randomUUID()}`));
    });
  }

  deleteCopy(agentId: string, computerId?: string): Promise<void> {
    return this.#serial(async () => {
      if (this.#move(agentId)) throw new Error(sourceText("error.agent.moveLost"));
      const bot = this.away().find((entry) => entry.agentId === agentId);
      if (computerId !== undefined && bot?.computerId !== computerId) return;
      if (bot && !this.#listed(agentId))
        await this.#options
          .giveBelongings({ id: agentId, name: bot.name }, { keys: [], complete: true, autoApprove: null })
          .catch((error: unknown) => logger.warn("The keys of a deleted bot stay for now.", toLogValue(error)));
      await this.#dropAway(agentId);
    });
  }

  dropOutgoing(agentId: string): Promise<void> {
    return this.#serial(async () => {
      if (!this.#move(agentId)) await removeTree(this.folder("outgoing", agentId));
    });
  }

  keepSafetyCopy(
    agentId: string,
    computerId: string,
    fresh: string,
    made: { syncedAt: string; contentMark: string | null },
  ): Promise<void> {
    return this.#serial(async () => {
      const manifest = await readManifest(fresh);
      if (manifest.agentId !== agentId || (await this.#damaged(fresh, manifest)) !== null)
        throw new Error("The safety copy did not arrive complete.");
      await flushTree(fresh);
      const away = this.folder("away", agentId);
      await mkdir(join(this.#root, "away"), { recursive: true, mode: 0o700 });
      const previous = `${away}.previous`;
      const older = (await exists(away)) && (await losesWork(away, fresh));
      await removeTree(previous);
      if (older) await this.#keepAside(agentId, away);
      if (await exists(away)) await rename(away, previous);
      await rename(fresh, away);
      await this.#update((state) => {
        const known = state.away.find((entry) => entry.agentId === agentId);
        return {
          ...state,
          hops: { ...state.hops, [agentId]: Math.max(state.hops[agentId] ?? 0, manifest.hop) },
          away: withAway(state.away, {
            agentId,
            computerId,
            name: manifest.name,
            ...made,
            fingerprint: manifest.fingerprint,
            left: known?.left ?? false,
            keepsKeys: older || (known?.keepsKeys ?? false),
            autoApprove: known?.autoApprove ?? null,
            channels: known?.channels ?? [],
            workflows: known?.workflows ?? [],
          }),
        };
      });
      await this.#remove(previous);
    });
  }

  keepBelongings(agentId: string, belongings: BotBelongings): Promise<void> {
    return this.#serial(async () => {
      const bot = this.away().find((entry) => entry.agentId === agentId);
      if (!bot || this.#listed(agentId)) return;
      const complete = belongings.complete && !bot.keepsKeys;
      await this.#options.giveBelongings(
        { id: agentId, name: bot.name },
        { keys: belongings.keys, complete, autoApprove: null },
      );
      if (bot.autoApprove !== belongings.autoApprove)
        await this.#update((state) => ({
          ...state,
          away: withAway(state.away, { ...bot, autoApprove: belongings.autoApprove }),
        }));
    });
  }

  restoreSafetyCopy(agentId: string, moveId: string): Promise<void> {
    return this.#serial(async () => {
      if (this.#listed(agentId)) throw new Error(sourceText("error.agent.moveExists", { name: agentId }));
      const arrived = this.#move(agentId);
      if (arrived && arrived.step !== "received") throw new Error(sourceText("error.agent.moveLost"));
      const bot = this.away().find((entry) => entry.agentId === agentId);
      const computerId = arrived?.computerId ?? bot?.computerId;
      if (computerId === undefined) throw new Error(sourceText("error.agent.unknown", { id: agentId }));
      const usable = arrived ? await this.#readyArrived(arrived, bot !== undefined) : false;
      if (!usable) await this.#unpackSafetyCopy(agentId, moveId);
      const move: StationMove = {
        agentId,
        moveId: arrived && usable ? arrived.moveId : moveId,
        computerId,
        step: "restoring",
      };
      await this.#setMove(move);
      await this.#restore(move);
    });
  }

  async #pack({ agentId, moveId }: MoveRequest, agent: MovableBot): Promise<BotManifest> {
    const { service } = this.#options;
    const home = this.#options.home();
    const folder = this.folder("outgoing", agentId);
    await removeTree(folder);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const rowsFile = join(folder, ROWS_FILE);
    const packedAt = new Date().toISOString();
    const fingerprint = service.agentMoveFingerprint(agentId);
    const rows = service.packAgentForMove(agentId, rowsFile);
    const live = await liveFiles(rowsFile, agentId, home);
    await this.#requireSpace(process.platform === "darwin" ? 0 : await sizeOf(live));
    await packFiles(folder, live);
    const manifest: BotManifest = {
      version: 1,
      moveId,
      agentId,
      name: agent.name,
      schemaVersion: LATEST_SCHEMA_VERSION,
      hop: this.#hop(agentId),
      rowsDigest: await digestFile(rowsFile),
      packedAt,
      fingerprint,
      userData: home.userData,
      marionRoot: home.marionRoot,
      rows,
      files: await describeFiles(join(folder, FILES_FOLDER)),
    };
    await writeManifest(folder, manifest);
    return manifest;
  }

  async #adopt(
    { agentId, moveId, computerId }: MoveRequest,
    belongings: BotBelongings,
    restored = false,
  ): Promise<void> {
    const { service } = this.#options;
    const home = this.#options.home();
    const folder = this.folder("incoming", agentId);
    const manifest = await readManifest(folder);
    const away = this.folder("away", agentId);
    const older = (await exists(away)) && (await losesWork(away, folder));
    const left = await this.#leftProfile(agentId);
    const profile = (agentJson: string) => this.#profileHere(agentJson, left);
    if (!this.#listed(agentId)) {
      const account = this.#packedAccount(join(folder, ROWS_FILE), profile);
      const homeOf = (provider: "claude" | "codex") =>
        this.#options.providerHome(provider, account?.provider === provider ? account.id : null);
      await placeFiles(folder, agentId, {
        home,
        claudeHome: homeOf("claude"),
        codexHome: homeOf("codex"),
        setAside: this.#aside(),
      });
      service.adoptMovedAgent({
        agentId,
        packPath: join(folder, ROWS_FILE),
        paths: movedPaths(manifest, home),
        profile,
        leftAt: restored ? null : manifest.packedAt,
      });
    }
    service.adoptMovedLearning(agentId, join(folder, ROWS_FILE));
    await this.#takeHome(agentId);
    const keepsKeys = older || this.away().some((entry) => entry.agentId === agentId && entry.keepsKeys);
    const given = { ...belongings, complete: belongings.complete && !keepsKeys };
    const keysHere = await this.#options.giveBelongings(this.#agent(agentId), given).then(
      () => belongings.complete || restored,
      (error: unknown) => {
        logger.error("The keys of a moved bot could not be saved.", toLogValue(error));
        return false;
      },
    );
    service.flushMovedAgent();
    if (older) await this.#keepAside(agentId, away);
    await this.#update((state) => ({
      ...state,
      moves: withMove(state.moves, { agentId, moveId, computerId, step: "adopted" }),
      hops: { ...state.hops, [agentId]: Math.max(state.hops[agentId] ?? 0, manifest.hop) + 1 },
      away: state.away.filter((entry) => entry.agentId !== agentId),
      keysMissing: [...state.keysMissing.filter((id) => id !== agentId), ...(keysHere ? [] : [agentId])],
    }));
    await this.#dropAway(agentId);
    service.movedAgentSettled(agentId);
  }

  async #leave(move: StationMove): Promise<void> {
    const { agentId } = move;
    const { service } = this.#options;
    const outgoing = this.folder("outgoing", agentId);
    const away = this.folder("away", agentId);
    if (move.step === "released") {
      if (await exists(outgoing)) {
        await mkdir(join(this.#root, "away"), { recursive: true, mode: 0o700 });
        await removeTree(away);
        await rename(outgoing, away);
      }
      const { hop } = await readManifest(away);
      const rows = join(away, ROWS_FILE);
      const home = this.#options.home();
      const changed = await changedSince(away, await liveFiles(rows, agentId, home));
      if (changed !== null) {
        logger.warn("A file changed after the bot left. The old folder is kept.", { file: changed });
        await putWorkspaceAside(agentId, home, this.#aside());
      }
      await removeTree(this.#homeRows(agentId));
      await copyTree(rows, this.#homeRows(agentId));
      await flushTree(this.#homeRows(agentId));
      await flushTree(away);
      await this.#update((state) => ({
        ...state,
        moves: withMove(state.moves, { ...move, step: "leaving" }),
        hops: { ...state.hops, [agentId]: hop + 1 },
      }));
    }
    await service.removeMovedAgent(agentId, join(away, ROWS_FILE));
    service.flushMovedAgent();
    await this.#forgetMove(move);
  }

  async #restore(move: StationMove): Promise<void> {
    const { agentId } = move;
    const autoApprove = this.away().find((bot) => bot.agentId === agentId)?.autoApprove ?? null;
    try {
      await this.#adopt(move, { keys: [], complete: false, autoApprove }, true);
    } catch (error) {
      if (!this.#listed(agentId)) await this.#setMove({ ...move, step: "received" });
      throw error;
    }
    await this.#forgetMove(move);
  }

  async #unpackSafetyCopy(agentId: string, moveId: string): Promise<void> {
    const away = this.folder("away", agentId);
    const incoming = this.folder("incoming", agentId);
    const manifest = await readManifest(away);
    const damaged = await this.#damaged(away, manifest);
    if (damaged === ROWS_FILE) throw new Error(sourceText("error.agent.moveDamaged", { file: damaged }));
    if (damaged !== null) logger.warn("A file of a safety copy is not complete.", { file: damaged });
    await this.#requireSpace(0);
    await removeTree(incoming);
    await copyTree(away, incoming);
    await this.#readyIncoming(agentId, manifest, moveId);
  }

  async #readyArrived({ agentId, moveId }: MoveRequest, copied: boolean): Promise<boolean> {
    const incoming = this.folder("incoming", agentId);
    try {
      await this.#readyIncoming(agentId, await readManifest(incoming), moveId);
      return true;
    } catch (error) {
      if (!copied) throw error;
      logger.warn("A package that arrived cannot be used. The safety copy is used.", toLogValue(error));
      await this.#keepAside(agentId, incoming);
      await this.#forgetMove({ agentId, moveId, computerId: "" });
      return false;
    }
  }

  async #readyIncoming(agentId: string, manifest: BotManifest, moveId: string): Promise<void> {
    const incoming = this.folder("incoming", agentId);
    const rows = join(incoming, ROWS_FILE);
    await upgradePackedRows(rows, agentId);
    await writeManifest(incoming, {
      ...manifest,
      moveId,
      schemaVersion: LATEST_SCHEMA_VERSION,
      rowsDigest: await digestFile(rows),
    });
    this.#options.service.checkMovedAgent(agentId, rows, movedPaths(manifest, this.#options.home()), true);
    await flushTree(incoming);
  }

  async #belongings(agentId: string): Promise<BotBelongings> {
    const belongings = await this.#options.belongings(agentId);
    return this.#store.get().keysMissing.includes(agentId) ? { ...belongings, complete: false } : belongings;
  }

  async #keepAside(agentId: string, folder: string): Promise<void> {
    if (!(await exists(folder))) return;
    logger.warn("An earlier copy of a bot is kept aside.", { agentId });
    await mkdir(this.#aside(), { recursive: true, mode: 0o700 });
    await rename(folder, join(this.#aside(), `${agentId}-${randomUUID()}`));
  }

  async #damaged(folder: string, manifest: BotManifest): Promise<string | null> {
    if ((await digestFile(join(folder, ROWS_FILE))) !== manifest.rowsDigest) return ROWS_FILE;
    return filesDiffer(folder, manifest);
  }

  async #requireSpace(needed: number): Promise<void> {
    const { bavail, bsize } = await statfs(this.#options.home().userData);
    if (bavail * bsize < needed + SPARE_BYTES) throw new Error(sourceText("error.agent.moveSpace"));
  }

  #listed(agentId: string): boolean {
    return this.#options.service.listAgents().some(({ id }) => id === agentId);
  }

  #hop(agentId: string): number {
    return this.#store.get().hops[agentId] ?? 0;
  }

  #aside(): string {
    return join(this.#root, "set-aside");
  }

  async #remove(path: string): Promise<void> {
    await removeTree(path).catch((error: unknown) =>
      logger.warn("A copy of a moved bot could not be removed.", toLogValue(error)),
    );
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work, work);
    this.#work = next.catch(() => undefined);
    return next;
  }

  #homeRows(agentId: string): string {
    return `${this.folder("home", agentId)}.db`;
  }

  #agent(agentId: string): MovableBot {
    const agent = this.#options.service.listAgents().find(({ id }) => id === agentId);
    if (!agent) throw new Error(sourceText("error.agent.unknown", { id: agentId }));
    return agent;
  }

  #move(agentId: string): StationMove | undefined {
    return this.#store.get().moves.find((move) => move.agentId === agentId);
  }

  async #leftProfile(agentId: string): Promise<DynamicRecord | null> {
    if (!this.away().some((bot) => bot.agentId === agentId && bot.left)) return null;
    const rows = this.#homeRows(agentId);
    if (!(await exists(rows))) return null;
    return packedProfile(rows);
  }

  #profileHere(agentJson: string, left: DynamicRecord | null): string {
    const moved = databaseRow(JSON.parse(agentJson)) ?? {};
    const own = Object.fromEntries(
      Object.entries(moved).filter(([key]) => !HOME_FIELDS.some((field) => field === key)),
    );
    const { hasAccount, hasBrowserProfile } = this.#options;
    const home = Object.fromEntries(
      HOME_FIELDS.flatMap((field) => {
        const value = left?.[field];
        if (value === undefined || field === "pendingRuntime") return [];
        if (field === "browserProfileId" && !(typeof value === "string" && hasBrowserProfile(value))) return [];
        const account = field === "providerAccountId" || field === "pinnedAccountId";
        if (account && !(typeof value === "string" && hasAccount(value) && left?.provider === moved.provider))
          return [];
        return [[field, value]];
      }),
    );
    return JSON.stringify({ ...own, ...home });
  }

  #packedAccount(rows: string, profile: (agentJson: string) => string): { provider: string; id: string } | null {
    const here = databaseRow(JSON.parse(profile(JSON.stringify(packedProfile(rows)))));
    const { provider, providerAccountId } = here ?? {};
    return typeof provider === "string" && typeof providerAccountId === "string"
      ? { provider, id: providerAccountId }
      : null;
  }

  async #takeHome(agentId: string): Promise<void> {
    const bot = this.away().find((entry) => entry.agentId === agentId && entry.left);
    if (!bot) return;
    const rows = this.#homeRows(agentId);
    if (await exists(rows)) {
      await upgradePackedRows(rows, agentId);
      restoreHomeRows(this.#options.connection(), rows);
    }
    restoreWorkflowPlaces(this.#options.connection(), agentId, bot.workflows);
    for (const place of bot.channels) this.#options.service.rejoinChannel(place, agentId);
  }

  #setMove(move: StationMove): Promise<void> {
    return this.#update((state) => ({ ...state, moves: withMove(state.moves, move) }));
  }

  async #forgetMove({ agentId, moveId }: MoveRequest): Promise<void> {
    await this.#update((state) => ({
      ...state,
      moves: state.moves.filter((entry) => entry.agentId !== agentId || entry.moveId !== moveId),
    }));
    this.#options.service.releaseAgentFromMove(agentId);
    for (const kind of ["outgoing", "incoming"] as const) await this.#remove(this.folder(kind, agentId));
  }

  async #dropAway(agentId: string): Promise<void> {
    await this.#update((state) => ({ ...state, away: state.away.filter((entry) => entry.agentId !== agentId) }));
    await this.#remove(this.folder("away", agentId));
    await this.#remove(this.#homeRows(agentId));
  }

  async #update(change: (state: StationState) => StationState): Promise<void> {
    await runCauseEffect(this.#store.update(change));
    await flushFolder(this.#root);
    this.#options.changed();
  }
}

function withMove(moves: readonly StationMove[], move: StationMove): StationMove[] {
  return [...moves.filter(({ agentId }) => agentId !== move.agentId), move];
}

function withAway(away: readonly AwayBot[], bot: AwayBot): AwayBot[] {
  return [...away.filter(({ agentId }) => agentId !== bot.agentId), bot];
}

function packedProfile(rows: string): DynamicRecord | null {
  const db = new DatabaseSync(rows, { readOnly: true });
  try {
    const row = databaseRow(db.prepare("SELECT agent_json FROM projection_agents LIMIT 1").get());
    return row ? databaseRow(JSON.parse(requiredStringColumn(row, "agent_json"))) : null;
  } finally {
    db.close();
  }
}
