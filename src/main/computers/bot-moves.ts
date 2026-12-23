import { randomUUID } from "node:crypto";
import type { AwayCopy, BotMove, BotMovePlan, BotMoveStep } from "@marion/contracts/ipc";
import { LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import type { StationApi } from "./move-channel";
import type { AwayBot, MoveRequest, MoveStation, ReportedBot, StationMove, StationReport } from "./move-station";
import type { FetchOptions } from "./package-transfer";

const logger = createMarionLogger("bot-moves");

export interface MovePlace {
  id: string;
  name: string;
  host: string | null;
  station: StationApi;
  online: () => boolean;
}

export interface BotMovesOptions {
  station: MoveStation;
  here: () => MovePlace;
  places: () => MovePlace[];
  providerReady: (place: MovePlace, provider: string) => Promise<boolean>;
  send: (host: string, folder: string, agentId: string) => Promise<void>;
  fetch: (options: FetchOptions) => Promise<void>;
  changed: () => void;
}

interface PendingMove {
  source: { place: MovePlace; move: StationMove | null };
  target: { place: MovePlace; move: StationMove | null };
}

const NOTHING_KNOWN = { keys: [], complete: false, autoApprove: null };

export class BotMoves {
  readonly #options: BotMovesOptions;
  readonly #active = new Map<string, BotMove>();
  readonly #problems = new Map<string, BotMove>();
  #work: Promise<unknown> = Promise.resolve();

  constructor(options: BotMovesOptions) {
    this.#options = options;
  }

  moves(): BotMove[] {
    const held = this.#options.station
      .held()
      .filter(({ agentId }) => !this.#active.has(agentId))
      .map(({ agentId, name }): BotMove => ({ agentId, name, to: LOCAL_SERVER_ID, step: "held", problem: null }));
    const problems = [...this.#problems.values()].filter(
      ({ agentId }) => !held.some((move) => move.agentId === agentId),
    );
    return [...this.#active.values(), ...held, ...problems];
  }

  awayCopies(): Omit<AwayCopy, "only">[] {
    const { station } = this.#options;
    return station.away().map(({ agentId, name, syncedAt, computerId }) => ({ agentId, name, syncedAt, computerId }));
  }

  holds(agentId: string): boolean {
    return this.#active.has(agentId) || this.#options.station.moving(agentId);
  }

  waits(agentId: string): boolean {
    return this.#active.has(agentId) || this.#options.station.held().some((bot) => bot.agentId === agentId);
  }

  deleteCopy(agentId: string, computerId?: string): Promise<void> {
    return this.#serial(() => this.#options.station.deleteCopy(agentId, computerId));
  }

  dismiss(agentId: string): void {
    if (this.#problems.delete(agentId)) this.#options.changed();
  }

  async plan(agentId: string, to: string): Promise<BotMovePlan> {
    const { source, target } = await this.#route(agentId, to);
    const survey = await source.station.survey(agentId);
    return {
      agentId,
      name: survey.name,
      to,
      channels: survey.channels,
      workflows: survey.workflows,
      routines: survey.routines,
      folders: survey.folders,
      provider: survey.provider,
      providerReady: await this.#options.providerReady(target, survey.provider).catch(() => false),
    };
  }

  move(agentId: string, to: string): Promise<void> {
    if (this.#active.has(agentId)) return Promise.reject(new Error(sourceText("error.agent.moveLost")));
    this.#problems.delete(agentId);
    this.#step(agentId, agentId, to, "waiting");
    return this.#serial(async () => {
      let name = agentId;
      try {
        const { source, target } = await this.#route(agentId, to);
        ({ name } = await source.station.survey(agentId));
        const computerId = target.host === null ? source.id : target.id;
        await this.#run({ agentId, moveId: randomUUID(), computerId }, name, source, target);
        this.#active.delete(agentId);
        this.#options.changed();
      } catch (error) {
        this.#active.delete(agentId);
        const problem = error instanceof Error ? error.message : String(error);
        this.#problems.set(agentId, { agentId, name, to, step: "failed", problem });
        this.#options.changed();
        throw error;
      }
    });
  }

  alone(work: () => Promise<void>): Promise<void> {
    return this.#serial(work);
  }

  busy(): boolean {
    return this.#active.size > 0;
  }

  restore(agentId: string): Promise<void> {
    return this.#serial(async () => {
      const { hops } = await this.#options.station.report();
      const online = this.#options.places().filter((place) => place.online());
      for (const place of online) {
        const { bots } = await place.station.report();
        if (bots.some((bot) => bot.agentId === agentId && bot.hop >= (hops[agentId] ?? 0)))
          throw new Error(sourceText("error.agent.restoreOnline", { name: place.name }));
      }
      const name = this.#options.station.away().find((bot) => bot.agentId === agentId)?.name ?? agentId;
      this.#step(agentId, name, LOCAL_SERVER_ID, "arriving");
      try {
        await this.#options.station.restoreSafetyCopy(agentId, randomUUID());
      } finally {
        this.#active.delete(agentId);
        this.#options.changed();
      }
    });
  }

  async keepHere(agentId: string): Promise<void> {
    if (this.#active.has(agentId)) throw new Error(sourceText("error.agent.moveLost"));
    await this.#serial(() => this.#options.station.keepHere(agentId));
    this.#problems.delete(agentId);
    this.#options.changed();
  }

  settle(place: MovePlace): Promise<boolean> {
    return this.#serial(async () => {
      if (!place.online()) return true;
      await this.#options.station.resume();
      const here = this.#options.here();
      const [own, other] = await Promise.all([here.station.report(), place.station.report()]);
      const ids = new Set([...own.moves, ...other.moves].map(({ moveId }) => moveId));
      for (const moveId of ids) {
        const mine = own.moves.find((move) => move.moveId === moveId) ?? null;
        const theirs = other.moves.find((move) => move.moveId === moveId) ?? null;
        const move = mine ?? theirs;
        if (!move || (!(mine && theirs) && move.computerId !== place.id)) continue;
        const mineIsSource = isSource(mine) || isTarget(theirs);
        const pending: PendingMove = mineIsSource
          ? { source: { place: here, move: mine }, target: { place, move: theirs } }
          : { source: { place, move: theirs }, target: { place: here, move: mine } };
        await this.#resume(pending).then(
          () => this.dismiss(move.agentId),
          (error: unknown) => logger.warn("A stopped move waits.", toLogValue(error)),
        );
      }
      return this.#putOldCopiesAside(place);
    });
  }

  copyFrom(place: MovePlace): Promise<void> {
    return this.#serial(async () => {
      const { host } = place;
      if (host === null || !place.online()) return;
      const here = this.#options.here();
      const own = await here.station.report();
      const other = await place.station.report();
      if (other.schemaVersion > own.schemaVersion) return;
      for (const bot of other.bots) {
        const { agentId } = bot;
        const copy = own.away.find((entry) => entry.agentId === agentId);
        if (bot.hop < (own.hops[agentId] ?? 0) || own.bots.some((entry) => entry.agentId === agentId)) continue;
        if ([...own.moves, ...other.moves].some((move) => move.agentId === agentId)) continue;
        await this.#copyOne(host, place, bot, copy).catch((error: unknown) =>
          logger.info("The safety copy of a bot waits.", toLogValue(error)),
        );
        if (this.#options.station.away().some((entry) => entry.agentId === agentId && entry.computerId === place.id))
          await place.station
            .belongings(agentId)
            .then((belongings) => this.#options.station.keepBelongings(agentId, belongings))
            .catch((error: unknown) => logger.info("The keys of a bot wait.", toLogValue(error)));
      }
    });
  }

  async #copyOne(host: string, place: MovePlace, bot: ReportedBot, copy: AwayBot | undefined): Promise<void> {
    const { station } = this.#options;
    const { agentId } = bot;
    const contentMark = await place.station.contentMark(agentId);
    if (copy?.computerId === place.id && copy.fingerprint === bot.fingerprint && copy.contentMark === contentMark)
      return;
    const away = station.folder("away", agentId);
    const fresh = `${away}.fresh`;
    const syncedAt = new Date().toISOString();
    const bring = async (previous: string | null) => {
      await this.#options.fetch({ host, agentId, target: fresh, previous });
      await station.keepSafetyCopy(agentId, place.id, fresh, { syncedAt, contentMark });
    };
    try {
      await place.station.pack({ agentId, moveId: randomUUID(), computerId: place.id }, "copy");
      if (copy === undefined) await bring(null);
      else
        await bring(away).catch((error: unknown) => {
          if (!place.online()) throw error;
          logger.warn("The safety copy of a bot is copied again as a whole.", toLogValue(error));
          return bring(null);
        });
    } finally {
      await place.station
        .dropOutgoing(agentId)
        .catch((error: unknown) => logger.info("A packed copy of a bot stays for now.", toLogValue(error)));
    }
  }

  async #run(request: MoveRequest, name: string, source: MovePlace, target: MovePlace): Promise<void> {
    const { agentId } = request;
    const step = (next: BotMoveStep) => this.#step(agentId, name, target.id, next);
    let released = false;
    try {
      const [from, to] = await Promise.all([source.station.report(), target.station.report()]);
      if (from.schemaVersion !== to.schemaVersion) throw new Error(sourceText("error.agent.moveVersions"));
      if (to.bots.some((bot) => bot.agentId === agentId))
        throw new Error(sourceText("error.agent.moveExists", { name }));
      step("packing");
      await source.station.pack(request, "move");
      step("sending");
      await this.#transfer(source, target, agentId);
      step("checking");
      await target.station.receive(request).catch(async (error: unknown) => {
        if (target.host !== null || !source.online()) throw error;
        await this.#transfer(source, target, agentId, true);
        await target.station.receive(request);
      });
      released = true;
      const belongings = await source.station.release(request);
      step("arriving");
      await target.station.adopt(request, belongings);
    } catch (error) {
      if (released) {
        await this.#resolve(request, source, target).catch((failure: unknown) =>
          logger.warn("A stopped move waits for the other computer.", toLogValue(failure)),
        );
        if (await this.#arrived(target, agentId)) return;
      } else await this.#cancel(request, source, target);
      throw error;
    }
    await this.#complete(request, source, target).catch((error: unknown) =>
      logger.warn("The end of a move waits for the other computer.", toLogValue(error)),
    );
  }

  async #arrived(target: MovePlace, agentId: string): Promise<boolean> {
    return target.station.report().then(
      ({ bots, moves }) =>
        bots.some((bot) => bot.agentId === agentId) && !moves.some((move) => move.agentId === agentId),
      () => false,
    );
  }

  async #transfer(source: MovePlace, target: MovePlace, agentId: string, whole = false): Promise<void> {
    const { station } = this.#options;
    if (source.host === null && target.host !== null)
      await this.#options.send(target.host, station.folder("outgoing", agentId), agentId);
    else if (source.host !== null && target.host === null)
      await this.#options.fetch({
        host: source.host,
        agentId,
        target: station.folder("incoming", agentId),
        previous:
          !whole && station.away().some((bot) => bot.agentId === agentId) ? station.folder("away", agentId) : null,
      });
    else throw new Error(sourceText("error.agent.moveThroughMac"));
  }

  async #complete(request: MoveRequest, source: MovePlace, target: MovePlace): Promise<void> {
    await source.station.finish(request);
    await target.station.settle(request);
  }

  async #cancel(request: MoveRequest, source: MovePlace, target: MovePlace): Promise<void> {
    for (const place of [target, source])
      await place.station
        .cancel(request)
        .catch((error: unknown) => logger.warn("A stopped move could not be cleaned up yet.", toLogValue(error)));
  }

  async #resolve(request: MoveRequest, source: MovePlace, target: MovePlace): Promise<void> {
    const [from, to] = await Promise.all([source.station.report(), target.station.report()]);
    const find = (report: StationReport) => report.moves.find((move) => move.moveId === request.moveId) ?? null;
    await this.#resume({ source: { place: source, move: find(from) }, target: { place: target, move: find(to) } });
  }

  async #resume({ source, target }: PendingMove): Promise<void> {
    const move = source.move ?? target.move;
    if (!move || move.step === "restoring") return;
    const { agentId, moveId, computerId } = move;
    const request: MoveRequest = { agentId, moveId, computerId };
    const [from, to] = await Promise.all([source.place.station.report(), target.place.station.report()]);
    const atSource = from.bots.find((bot) => bot.agentId === agentId);
    const atTarget = to.bots.find((bot) => bot.agentId === agentId);
    const leaves = source.move?.step === "released" || source.move?.step === "leaving";
    if (source.move?.step === "leaving" || (target.move?.step === "adopted" && atTarget)) {
      await this.#complete(request, source.place, target.place);
      return;
    }
    if (isTarget(target.move) && (leaves || target.move?.step === "adopted")) {
      const belongings = leaves ? await source.place.station.release(request) : NOTHING_KNOWN;
      try {
        await target.place.station.adopt(request, belongings);
      } catch (error) {
        await target.place.station.cancel(request);
        await source.place.station.cancel(request);
        throw error;
      }
      await this.#complete(request, source.place, target.place);
      return;
    }
    if (leaves && atTarget && atTarget.hop > (atSource?.hop ?? 0)) {
      await source.place.station.finish(request);
      return;
    }
    if (target.move?.step === "received" && atTarget) {
      await target.place.station.settle(request);
      return;
    }
    if (target.move?.step === "received" && !atSource && !from.away.some((bot) => bot.agentId === agentId)) return;
    await target.place.station.cancel(request);
    await source.place.station.cancel(request);
  }

  async #putOldCopiesAside(place: MovePlace): Promise<boolean> {
    let done = true;
    const here = this.#options.here();
    const [own, other] = await Promise.all([here.station.report(), place.station.report()]);
    for (const bot of other.bots) {
      const { agentId } = bot;
      if ([...own.moves, ...other.moves].some((move) => move.agentId === agentId)) continue;
      const mine = own.bots.find((entry) => entry.agentId === agentId);
      const elsewhere = own.away.some((entry) => entry.agentId === agentId && entry.computerId !== place.id);
      const newest = own.hops[agentId] ?? 0;
      const old = mine && mine.hop < bot.hop ? here : bot.hop < newest && (mine || elsewhere) ? place : null;
      if (old === null) continue;
      logger.warn("An older copy of a bot is put aside.", { computer: old.host === null ? "this" : "other" });
      await this.#putAside(old, { agentId, moveId: randomUUID(), computerId: place.id }).catch((error: unknown) => {
        done = false;
        logger.warn("An older copy of a bot could not be put aside yet.", toLogValue(error));
      });
    }
    return done;
  }

  async #putAside({ host, station }: MovePlace, request: MoveRequest): Promise<void> {
    try {
      await station.pack(request, "move");
      await station.release(request);
    } catch (error) {
      await station.cancel(request);
      throw error;
    }
    await station.finish(request);
    await (host === null ? this.#options.station.keepOldCopy(request.agentId) : station.setAside(request.agentId));
  }

  async #route(agentId: string, to: string): Promise<{ source: MovePlace; target: MovePlace }> {
    const places = [this.#options.here(), ...this.#options.places()];
    const target = places.find((place) => place.id === to);
    if (!target) throw new Error(sourceText("error.connector.computerUnknown"));
    if (!target.online()) throw new Error(sourceText("error.agent.moveOffline", { name: target.name }));
    let found: { place: MovePlace; hop: number } | null = null;
    for (const place of places) {
      if (!place.online()) continue;
      const { bots } = await place.station.report();
      const bot = bots.find((entry) => entry.agentId === agentId);
      if (bot && bot.hop > (found?.hop ?? -1)) found = { place, hop: bot.hop };
    }
    if (!found) throw new Error(sourceText("error.agent.moveSourceOffline"));
    if (found.place.id === to) throw new Error(sourceText("error.agent.moveExists", { name: agentId }));
    return { source: found.place, target };
  }

  #step(agentId: string, name: string, to: string, step: BotMoveStep): void {
    this.#active.set(agentId, { agentId, name, to, step, problem: null });
    this.#options.changed();
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#work.then(work, work);
    this.#work = next.catch(() => undefined);
    return next;
  }
}

function isSource(move: StationMove | null): boolean {
  return move?.step === "packed" || move?.step === "released" || move?.step === "leaving";
}

function isTarget(move: StationMove | null): boolean {
  return move?.step === "received" || move?.step === "adopted";
}
