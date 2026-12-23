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
import type { AgentService } from "../../backend/agent-service";
import { databaseRow, requiredStringColumn } from "../../backend/database/database-rows";
import { runCauseEffect } from "../../backend/effect-boundary";
import { LATEST_SCHEMA_VERSION } from "../../backend/marion-database-schema";
import { realFiles } from "../../backend/real-files";
import { PreferenceStore } from "../preference-file";
import {
  type BotHome,
  type BotManifest,
  copyTree,
  describeFiles,
  exists,
  FILES_FOLDER,
  filesDiffer,
  movedPaths,
  packFiles,
  placeFiles,
  ROWS_FILE,
  readManifest,
  writeManifest,
} from "./bot-package";

const { mkdir, readdir, rename, rm, statfs } = realFiles.promises;

const logger = createMarionLogger("move-station");

export const MOVES_FOLDER = "bot-moves";
const STATE_FILE = "state-v1.json";
const SPARE_BYTES = 1024 ** 3;

export type MoveStep = "packed" | "released" | "received" | "adopted";

export interface StationMove {
  agentId: string;
  moveId: string;
  step: MoveStep;
}

export interface ChannelPlace {
  channelId: string;
  title: string;
  lead: boolean;
}

export interface AwayBot {
  agentId: string;
  name: string;
  syncedAt: string;
  fingerprint: string;
  left: boolean;
  autoApprove: boolean | null;
  channels: ChannelPlace[];
  workflows: WorkflowPlace[];
}

interface StationState {
  version: 1;
  moves: StationMove[];
  away: AwayBot[];
  restored: string[];
}

export interface BotKey {
  name: string;
  value: string;
}

export interface BotBelongings {
  keys: BotKey[];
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

export interface StationReport {
  schemaVersion: number;
  moves: StationMove[];
  away: AwayBot[];
  bots: Array<{ agentId: string; name: string; fingerprint: string }>;
}

export interface MoveRequest {
  agentId: string;
  moveId: string;
}

export type MovableBot = Pick<AgentSummary, "id" | "name" | "provider" | "additionalFolders">;

export interface MovableBots
  extends Pick<
    AgentService,
    | "holdAgentForMove"
    | "keepAgentStillForMove"
    | "releaseAgentFromMove"
    | "agentMoveFingerprint"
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
  giveBelongings: (agent: MovableBot, belongings: BotBelongings) => Promise<void>;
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

const STEPS: readonly MoveStep[] = ["packed", "released", "received", "adopted"];

function decodeMove(value: unknown): StationMove | null {
  if (!isDynamicRecord(value) || typeof value.agentId !== "string" || typeof value.moveId !== "string") return null;
  const step = STEPS.find((candidate) => candidate === value.step);
  return step ? { agentId: value.agentId, moveId: value.moveId, step } : null;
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
    typeof value.name !== "string" ||
    typeof value.syncedAt !== "string" ||
    typeof value.fingerprint !== "string" ||
    !Array.isArray(value.channels) ||
    !Array.isArray(value.workflows)
  )
    return null;
  return {
    agentId: value.agentId,
    name: value.name,
    syncedAt: value.syncedAt,
    fingerprint: value.fingerprint,
    left: value.left === true,
    autoApprove: typeof value.autoApprove === "boolean" ? value.autoApprove : null,
    channels: value.channels.map(decodeChannel).filter((place) => place !== null),
    workflows: value.workflows.map(decodeWorkflow).filter((place) => place !== null),
  };
}

function decodeState(value: unknown): StationState | null {
  if (
    !isDynamicRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.moves) ||
    !Array.isArray(value.away) ||
    !Array.isArray(value.restored)
  )
    return null;
  return {
    version: 1,
    moves: value.moves.map(decodeMove).filter((move) => move !== null),
    away: value.away.map(decodeAway).filter((bot) => bot !== null),
    restored: value.restored.filter((id) => typeof id === "string"),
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
    bots: value.bots.flatMap((bot) =>
      isDynamicRecord(bot) &&
      typeof bot.agentId === "string" &&
      typeof bot.name === "string" &&
      typeof bot.fingerprint === "string"
        ? [{ agentId: bot.agentId, name: bot.name, fingerprint: bot.fingerprint }]
        : [],
    ),
  };
}

export function decodeBelongings(value: unknown): BotBelongings {
  if (!isDynamicRecord(value) || !Array.isArray(value.keys))
    throw new Error("The other computer sent keys that are not valid.");
  return {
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
      defaultValue: { version: 1, moves: [], away: [], restored: [] },
      decode: decodeState,
    });
  }

  async load(): Promise<void> {
    await mkdir(this.#root, { recursive: true, mode: 0o700 });
    await runCauseEffect(this.#store.load());
    for (const { agentId, step } of this.#store.get().moves)
      if (step === "released") this.#options.service.keepAgentStillForMove(agentId);
    const packed = this.#store.get().moves.filter(({ step }) => step === "packed");
    for (const { agentId, moveId } of packed) await this.#forgetMove(agentId, moveId);
    for (const { agentId } of this.#store.get().away) {
      const away = this.folder("away", agentId);
      const previous = `${away}.previous`;
      if (!(await exists(away)) && (await exists(previous))) await rename(previous, away);
    }
    for (const kind of ["incoming", "away"] as const) {
      const folder = join(this.#root, kind);
      const names = (await exists(folder)) ? await readdir(folder) : [];
      for (const name of names)
        if (name.endsWith(".partial") || name.includes(".fresh."))
          await rm(join(folder, name), { recursive: true, force: true });
    }
  }

  open(): void {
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

  held(): AwayBot[] {
    const { moves, away } = this.#store.get();
    return away.filter(({ agentId }) => moves.some((move) => move.agentId === agentId && move.step === "released"));
  }

  restored(): string[] {
    return this.#store.get().restored;
  }

  report(): Promise<StationReport> {
    return this.#serial(async () => {
      const { moves, away } = this.#store.get();
      return {
        schemaVersion: LATEST_SCHEMA_VERSION,
        moves,
        away,
        bots: this.#options.service.listAgents().map(({ id, name }) => ({
          agentId: id,
          name,
          fingerprint: this.#options.service.agentMoveFingerprint(id),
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

  async pack(request: MoveRequest, purpose: "move" | "copy"): Promise<BotManifest> {
    if (purpose === "move") await this.#started.promise;
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const { service } = this.#options;
      const home = this.#options.home();
      const agent = this.#agent(agentId);
      if (this.#move(agentId)) throw new Error(sourceText("error.agent.moveRunning", { name: agent.name }));
      service.holdAgentForMove(agentId);
      const folder = this.folder("outgoing", agentId);
      let kept = false;
      try {
        if (purpose === "move") await this.#setMove({ agentId, moveId, step: "packed" });
        await rm(folder, { recursive: true, force: true });
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const fingerprint = service.agentMoveFingerprint(agentId);
        const rows = service.packAgentForMove(agentId, join(folder, ROWS_FILE));
        await packFiles(folder, agentId, home);
        const manifest: BotManifest = {
          version: 1,
          moveId,
          agentId,
          name: agent.name,
          schemaVersion: LATEST_SCHEMA_VERSION,
          packedAt: new Date().toISOString(),
          fingerprint,
          userData: home.userData,
          marionRoot: home.marionRoot,
          rows,
          files: await describeFiles(join(folder, FILES_FOLDER)),
        };
        if (service.agentMoveFingerprint(agentId) !== fingerprint)
          throw new Error(sourceText("error.agent.moveChanged", { name: agent.name }));
        await writeManifest(folder, manifest);
        kept = purpose === "move";
        return manifest;
      } finally {
        if (!kept) {
          service.releaseAgentFromMove(agentId);
          if (purpose === "move") await this.#forgetMove(agentId, moveId);
        }
      }
    });
  }

  receive(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const folder = this.folder("incoming", request.agentId);
      const manifest = await this.#checked(folder, request);
      this.#options.service.checkMovedAgent(
        request.agentId,
        join(folder, ROWS_FILE),
        movedPaths(manifest, this.#options.home()),
      );
      await this.#setMove({ ...request, step: "received" });
    });
  }

  release(request: MoveRequest): Promise<BotBelongings> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const move = this.#move(agentId);
      if (move?.moveId !== moveId) throw new Error(sourceText("error.agent.moveLost"));
      const agent = this.#agent(agentId);
      const belongings = await this.#options.belongings(agentId);
      if (move.step === "released") return belongings;
      const manifest = await readManifest(this.folder("outgoing", agentId));
      if (this.#options.service.agentMoveFingerprint(agentId) !== manifest.fingerprint)
        throw new Error(sourceText("error.agent.moveChanged", { name: agent.name }));
      const left: AwayBot = {
        agentId,
        name: agent.name,
        syncedAt: manifest.packedAt,
        fingerprint: manifest.fingerprint,
        left: true,
        autoApprove: belongings.autoApprove,
        channels: this.#options.service.channelPlaces(agentId),
        workflows: workflowPlaces(this.#options.connection(), agentId),
      };
      await this.#update((state) => ({
        ...state,
        moves: [...state.moves.filter((entry) => entry.agentId !== agentId), { agentId, moveId, step: "released" }],
        away: [...state.away.filter((entry) => entry.agentId !== agentId), left],
      }));
      return belongings;
    });
  }

  adopt(request: MoveRequest, belongings: BotBelongings): Promise<void> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const { service } = this.#options;
      const home = this.#options.home();
      const move = this.#move(agentId);
      if (move?.moveId !== moveId) throw new Error(sourceText("error.agent.moveLost"));
      if (move.step === "adopted") return;
      const folder = this.folder("incoming", agentId);
      const manifest = await readManifest(folder);
      const left = await this.#leftProfile(agentId);
      const profile = (agentJson: string) => this.#profileHere(agentJson, left);
      if (!service.listAgents().some(({ id }) => id === agentId)) {
        const account = this.#packedAccount(join(folder, ROWS_FILE), profile);
        const homeOf = (provider: "claude" | "codex") =>
          this.#options.providerHome(provider, account?.provider === provider ? account.id : null);
        await placeFiles(folder, agentId, {
          home,
          claudeHome: homeOf("claude"),
          codexHome: homeOf("codex"),
          setAside: join(this.#root, "set-aside"),
        });
        service.adoptMovedAgent({
          agentId,
          packPath: join(folder, ROWS_FILE),
          paths: movedPaths(manifest, home),
          profile,
        });
      }
      service.adoptMovedLearning(agentId, join(folder, ROWS_FILE));
      await this.#takeHome(agentId);
      await this.#options.giveBelongings(this.#agent(agentId), belongings);
      await this.#setMove({ agentId, moveId, step: "adopted" });
      await this.#dropAway(agentId);
    });
  }

  finish(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const { agentId, moveId } = request;
      const move = this.#move(agentId);
      if (!move) return;
      if (move.moveId !== moveId || move.step !== "released") throw new Error(sourceText("error.agent.moveLost"));
      const outgoing = this.folder("outgoing", agentId);
      const away = this.folder("away", agentId);
      if (await exists(outgoing)) {
        await mkdir(join(this.#root, "away"), { recursive: true, mode: 0o700 });
        await rm(away, { recursive: true, force: true });
        await rename(outgoing, away);
      }
      await readManifest(away);
      await rm(this.#homeRows(agentId), { force: true });
      await copyTree(join(away, ROWS_FILE), this.#homeRows(agentId));
      await this.#options.service.removeMovedAgent(agentId, join(away, ROWS_FILE));
      await this.#forgetMove(agentId, moveId);
    });
  }

  settle(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      if (this.#move(request.agentId)?.step !== "adopted") return;
      await this.#forgetMove(request.agentId, request.moveId);
    });
  }

  cancel(request: MoveRequest): Promise<void> {
    return this.#serial(async () => {
      const move = this.#move(request.agentId);
      if (!move) await rm(this.folder("incoming", request.agentId), { recursive: true, force: true });
      if (!move || move.moveId !== request.moveId || move.step === "adopted") return;
      if (move.step === "received" && this.#options.service.listAgents().some(({ id }) => id === request.agentId))
        throw new Error(sourceText("error.agent.moveArrived"));
      if (move.step === "released") await this.#dropAway(request.agentId);
      await this.#forgetMove(request.agentId, request.moveId);
    });
  }

  keepHere(agentId: string): Promise<void> {
    return this.#serial(async () => {
      const move = this.#move(agentId);
      if (move?.step !== "released") return;
      await this.#dropAway(agentId);
      await this.#markRestored(agentId, true);
      await this.#forgetMove(agentId, move.moveId);
    });
  }

  putAsideDone(agentId: string): Promise<void> {
    return this.#serial(() => this.#markRestored(agentId, false));
  }

  setAside(agentId: string): Promise<void> {
    return this.#serial(async () => {
      const away = this.folder("away", agentId);
      if (await exists(away)) {
        const aside = join(this.#root, "set-aside");
        await mkdir(aside, { recursive: true, mode: 0o700 });
        await rename(away, join(aside, `${agentId}-${randomUUID()}`));
      }
      await this.#dropAway(agentId);
    });
  }

  dropOutgoing(agentId: string): Promise<void> {
    return this.#serial(async () => {
      if (!this.#move(agentId)) await rm(this.folder("outgoing", agentId), { recursive: true, force: true });
    });
  }

  keepSafetyCopy(agentId: string, fresh: string, syncedAt = new Date().toISOString()): Promise<void> {
    return this.#serial(async () => {
      const manifest = await readManifest(fresh);
      if (manifest.agentId !== agentId || (await filesDiffer(fresh, manifest)) !== null)
        throw new Error("The safety copy did not arrive complete.");
      const away = this.folder("away", agentId);
      await mkdir(join(this.#root, "away"), { recursive: true, mode: 0o700 });
      const previous = `${away}.previous`;
      await rm(previous, { recursive: true, force: true });
      if (await exists(away)) await rename(away, previous);
      await rename(fresh, away);
      await this.#update((state) => {
        const known = state.away.find((entry) => entry.agentId === agentId);
        const copy: AwayBot = {
          agentId,
          name: manifest.name,
          syncedAt,
          fingerprint: manifest.fingerprint,
          left: known?.left ?? false,
          autoApprove: known?.autoApprove ?? null,
          channels: known?.channels ?? [],
          workflows: known?.workflows ?? [],
        };
        return { ...state, away: [...state.away.filter((entry) => entry.agentId !== agentId), copy] };
      });
      await rm(previous, { recursive: true, force: true });
    });
  }

  async restoreSafetyCopy(agentId: string, moveId: string): Promise<void> {
    const away = this.folder("away", agentId);
    const incoming = this.folder("incoming", agentId);
    const manifest = await readManifest(away);
    await rm(incoming, { recursive: true, force: true });
    await copyTree(away, incoming);
    await writeManifest(incoming, { ...manifest, moveId });
    const autoApprove = this.away().find((bot) => bot.agentId === agentId)?.autoApprove ?? null;
    await this.receive({ agentId, moveId });
    await this.adopt({ agentId, moveId }, { keys: [], autoApprove });
    await this.settle({ agentId, moveId });
    await this.#markRestored(agentId, true);
  }

  #markRestored(agentId: string, restored: boolean): Promise<void> {
    return this.#update((state) => ({
      ...state,
      restored: [...state.restored.filter((id) => id !== agentId), ...(restored ? [agentId] : [])],
    }));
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

  async #checked(folder: string, request: MoveRequest): Promise<BotManifest> {
    const manifest = await readManifest(folder);
    if (manifest.agentId !== request.agentId || manifest.moveId !== request.moveId)
      throw new Error(sourceText("error.agent.moveLost"));
    if (manifest.schemaVersion !== LATEST_SCHEMA_VERSION) throw new Error(sourceText("error.agent.moveVersions"));
    const { bavail, bsize } = await statfs(this.#options.home().userData);
    const needed = manifest.files.reduce((total, file) => total + file.size, SPARE_BYTES);
    if (bavail * bsize < needed) throw new Error(sourceText("error.agent.moveSpace"));
    const damaged = await filesDiffer(folder, manifest);
    if (damaged !== null) throw new Error(sourceText("error.agent.moveDamaged", { file: damaged }));
    return manifest;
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
    if (await exists(rows)) restoreHomeRows(this.#options.connection(), rows);
    restoreWorkflowPlaces(this.#options.connection(), agentId, bot.workflows);
    for (const place of bot.channels) this.#options.service.rejoinChannel(place, agentId);
  }

  async #setMove(move: StationMove): Promise<void> {
    await this.#update((state) => ({
      ...state,
      moves: [...state.moves.filter((entry) => entry.agentId !== move.agentId), move],
    }));
  }

  async #forgetMove(agentId: string, moveId: string): Promise<void> {
    await this.#update((state) => ({
      ...state,
      moves: state.moves.filter((entry) => entry.agentId !== agentId || entry.moveId !== moveId),
    }));
    this.#options.service.releaseAgentFromMove(agentId);
    for (const kind of ["outgoing", "incoming"] as const)
      await rm(this.folder(kind, agentId), { recursive: true, force: true }).catch((error: unknown) =>
        logger.warn("A copy of a moved bot could not be removed.", toLogValue(error)),
      );
  }

  async #dropAway(agentId: string): Promise<void> {
    await this.#update((state) => ({ ...state, away: state.away.filter((entry) => entry.agentId !== agentId) }));
    await rm(this.folder("away", agentId), { recursive: true, force: true });
    await rm(this.#homeRows(agentId), { force: true });
  }

  async #update(change: (state: StationState) => StationState): Promise<void> {
    await runCauseEffect(this.#store.update(change));
    this.#options.changed();
  }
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
