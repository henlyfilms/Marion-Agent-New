import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { followsSelectedComputer } from "@marion/contracts/computer-routing";
import {
  type AddComputerInput,
  type AnswerMacStepInput,
  type AwayCopy,
  type BotMovePlan,
  type ComputerBot,
  type ComputerEvent,
  type ComputerLinkState,
  type ComputerSummary,
  type ComputersOverview,
  type ComputerUpdate,
  decodeComputerBot,
  IPC_ENDPOINTS,
  isMacStepsSetting,
  LOCAL_SERVER_ID,
  type MacStepRef,
  type MacStepsSetting,
  type SetMacStepsInput,
} from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import { PreferenceStore } from "../preference-file";
import { BotMoves, type MovePlace } from "./bot-moves";
import { ComputerLink, type LinkEndpoint, type LinkState } from "./computer-link";
import { ExpectedPages, PAGE_CHANNEL } from "./expected-pages";
import { fetchLinkedFile, type LinkedFile, type LinkedFileRequest, removeOldFiles } from "./linked-file";
import { MAC_STEP_CHANNEL, remoteMacStepAsks } from "./mac-step-channel";
import { type MacStepPlace, MacSteps } from "./mac-steps";
import { localStation, remoteStation } from "./move-channel";
import type { MoveStation } from "./move-station";
import { Outbox } from "./outbox";
import { fetchPackage, sendPackage } from "./package-transfer";
import type { InstalledRemote } from "./remote-install";
import { changesSharedSettings, type SettingsCall, SharedSettings } from "./shared-settings";
import { isSshHost, knownSshHosts, openTunnel, type SshTunnel } from "./ssh";
import { computerProblem } from "./ssh-problem";

const logger = createMarionLogger("computers");

export const COMPUTERS_FILE = "marion-computers-v1.json";

interface StoredComputer {
  id: string;
  name: string;
  host: string;
  bots: ComputerBot[];
  macSteps: MacStepsSetting;
}

interface StoredComputers {
  version: 1;
  computers: StoredComputer[];
}

export interface RemoteInstall {
  port: number;
  session: string;
  state: InstalledRemote["state"];
  staysOn: boolean;
}

const UPDATE_OF: Readonly<Record<InstalledRemote["state"], ComputerUpdate>> = {
  ready: "current",
  busy: "waiting",
  newer: "newer",
  failed: "failed",
};

export interface ComputersServiceOptions {
  path: string;
  prepare: (host: string, copying: () => void) => Promise<RemoteInstall>;
  changed: (overview: ComputersOverview) => void;
  forwarded: (event: ComputerEvent) => void;
  outboxPath: string;
  openedFilesPath: string;
  macStepsPath: string;
  sharedSettingsPath: string;
  settingsHere: SettingsCall;
  sendHere: (payload: PhoneValue) => Promise<PhoneValue>;
  openPage: (url: string) => Promise<void>;
}

const SEND_MESSAGE = IPC_ENDPOINTS.agent.sendMessage.channel;
const DELETE_AGENT = IPC_ENDPOINTS.agent.deleteAgent.channel;
const SAFETY_COPY_INTERVAL_MS = 10 * 60_000;
const COPY_AFTER_ANSWER_MS = 15_000;
const LOOK_AGAIN_MS = 5_000;
const BACK_ONLINE_MS = 60_000;
const BACK_ONLINE_PROBE_MS = 250;
const SHARE_SETTINGS_AFTER_MS = 1_000;

interface RunningComputer {
  stored: StoredComputer;
  link: ComputerLink;
  tunnel: SshTunnel | null;
  installing: boolean;
  problem: string | null;
  reloads: number;
  botsRead: boolean;
  botsUnread: boolean;
  staysOn: boolean;
  update: ComputerUpdate;
  updating: boolean;
  connections: number;
  stopped: boolean;
  lookSoon: NodeJS.Timeout | null;
  copySoon: boolean;
}

function decodeBots(value: unknown): ComputerBot[] {
  return Array.isArray(value) ? value.map(decodeComputerBot).filter((bot) => bot !== null) : [];
}

function decodeStored(value: unknown): StoredComputers | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.computers)) return null;
  const computers: StoredComputer[] = [];
  for (const entry of value.computers) {
    if (!isDynamicRecord(entry)) return null;
    const { id, name, host } = entry;
    if (typeof id !== "string" || typeof name !== "string" || typeof host !== "string" || !isSshHost(host)) return null;
    computers.push({
      id,
      name,
      host,
      bots: decodeBots(entry.bots),
      macSteps: isMacStepsSetting(entry.macSteps) ? entry.macSteps : "ask",
    });
  }
  return { version: 1, computers };
}

export class ComputersService {
  readonly #options: ComputersServiceOptions;
  readonly #store: PreferenceStore<StoredComputers>;
  readonly #outbox: Outbox;
  readonly #macSteps: MacSteps;
  readonly #settings: SharedSettings;
  readonly #pages = new ExpectedPages();
  #settingsSoon: NodeJS.Timeout | null = null;
  readonly #running = new Map<string, RunningComputer>();
  #hosts: string[] = [];
  #moves: BotMoves | null = null;
  #station: MoveStation | null = null;
  #started = false;
  #sent = "";
  readonly #loaded = Promise.withResolvers<void>();
  #safetyTimer: NodeJS.Timeout | null = null;

  constructor(options: ComputersServiceOptions) {
    this.#options = options;
    this.#outbox = new Outbox(
      options.outboxPath,
      () => this.#publish(),
      (agentId) => this.#moves?.holds(agentId) ?? false,
    );
    this.#settings = new SharedSettings(options.sharedSettingsPath, options.settingsHere);
    this.#macSteps = new MacSteps({
      folder: options.macStepsPath,
      changed: () => this.#publish(),
      place: (computerId) => this.#macStepPlace(computerId),
    });
    this.#store = new PreferenceStore({
      path: options.path,
      defaultValue: { version: 1, computers: [] },
      decode: decodeStored,
    });
  }

  useStation(station: MoveStation): void {
    this.#station = station;
    this.#moves = new BotMoves({
      station,
      here: () => ({
        id: LOCAL_SERVER_ID,
        name: hostname().replace(/\.local$/u, ""),
        host: null,
        station: localStation(station),
        online: () => true,
      }),
      places: () => [...this.#running.values()].map((computer) => this.#place(computer)),
      providerReady: (place, provider) => this.#providerReady(place, provider),
      send: sendPackage,
      fetch: fetchPackage,
      changed: () => this.#publish(),
    });
    this.#safetyTimer = setInterval(() => this.#lookAfterAll(), SAFETY_COPY_INTERVAL_MS);
    this.#safetyTimer.unref();
    this.#lookAfterAll();
  }

  stationChanged(): void {
    this.#publish();
  }

  planMove(agentId: string, to: string): Promise<BotMovePlan> {
    return this.#requireMoves().plan(agentId, to);
  }

  async moveBot(agentId: string, to: string): Promise<ComputersOverview> {
    try {
      await this.#requireMoves().move(agentId, to);
      await this.#handOverArrived();
      await this.#readAllBots();
    } finally {
      this.#lookAfterAll();
    }
    return this.overview();
  }

  async restoreBot(agentId: string): Promise<ComputersOverview> {
    await this.#requireMoves().restore(agentId);
    await this.#outbox.handOver(agentId, this.#options.sendHere);
    await this.#forgetBot(agentId);
    return this.overview();
  }

  async keepBotHere(agentId: string): Promise<ComputersOverview> {
    await this.#requireMoves().keepHere(agentId);
    await this.#handOverArrived();
    return this.overview();
  }

  async deleteCopy(agentId: string): Promise<ComputersOverview> {
    if (!this.#copies().some((copy) => copy.agentId === agentId && copy.only))
      throw new Error(sourceText("error.agent.moveLost"));
    await this.#requireMoves().deleteCopy(agentId);
    return this.overview();
  }

  async #handOverArrived(): Promise<void> {
    for (const agentId of new Set(this.#outbox.agents()))
      if (this.#station?.livesHere(agentId)) await this.#outbox.handOver(agentId, this.#options.sendHere);
  }

  #copies(): AwayCopy[] {
    const moves = this.#moves;
    if (!moves) return [];
    return moves.awayCopies().map((copy) => {
      const computer = this.#running.get(copy.computerId);
      const only =
        !moves.waits(copy.agentId) &&
        (computer === undefined ||
          (computer.link.state === "online" &&
            computer.botsRead &&
            !computer.stored.bots.some((bot) => bot.id === copy.agentId)));
      return { ...copy, only };
    });
  }

  async dismissMessage(id: string): Promise<ComputersOverview> {
    await this.#outbox.dismiss(id);
    return this.overview();
  }

  async setMacSteps({ computerId, setting }: SetMacStepsInput): Promise<ComputersOverview> {
    const computer = this.#running.get(computerId);
    if (!computer) throw new Error(sourceText("error.connector.computerUnknown"));
    await this.#save(
      this.#store
        .get()
        .computers.map((stored) => (stored.id === computerId ? { ...stored, macSteps: setting } : stored)),
    );
    computer.stored = { ...computer.stored, macSteps: setting };
    this.#macSteps.refresh(computerId);
    return this.#publish();
  }

  async answerMacStep(input: AnswerMacStepInput): Promise<ComputersOverview> {
    await this.#macSteps.answer(input);
    return this.overview();
  }

  stopMacStep({ id }: MacStepRef): ComputersOverview {
    this.#macSteps.stop(id);
    return this.overview();
  }

  dismissMove(agentId: string): ComputersOverview {
    this.#moves?.dismiss(agentId);
    return this.overview();
  }

  #requireMoves(): BotMoves {
    if (!this.#moves) throw new Error(sourceText("error.connector.computerUnknown"));
    return this.#moves;
  }

  #place(computer: RunningComputer): MovePlace {
    return {
      id: computer.stored.id,
      name: computer.stored.name,
      host: computer.stored.host,
      station: remoteStation((channel, payload) => computer.link.call(channel, payload)),
      online: () => computer.link.state === "online",
    };
  }

  #macStepPlace(computerId: string): MacStepPlace | null {
    const computer = this.#running.get(computerId);
    if (!computer) return null;
    return {
      id: computerId,
      name: computer.stored.name,
      setting: computer.stored.macSteps,
      asks: remoteMacStepAsks((channel, payload) => computer.link.call(channel, payload)),
      online: () => computer.link.state === "online",
    };
  }

  #lookAfterAll(): void {
    for (const computer of this.#running.values()) this.#lookAfter(computer);
  }

  #lookAfter(computer: RunningComputer, copy = true): void {
    const moves = this.#moves;
    if (!moves || computer.link.state !== "online") return;
    this.#macSteps.refresh(computer.stored.id);
    this.#shareSettings(computer);
    const place = this.#place(computer);
    void this.#lookAfterBots(computer, moves, place, copy).catch((error: unknown) =>
      logger.warn("The bots of another computer could not be checked.", toLogValue(error)),
    );
  }

  async #lookAfterBots(computer: RunningComputer, moves: BotMoves, place: MovePlace, copy: boolean): Promise<void> {
    if (computer.botsUnread) await this.#readBots(computer);
    try {
      if (!(await moves.settle(place))) this.#lookSoon(computer, LOOK_AGAIN_MS, false);
      await this.#handOverArrived();
    } finally {
      await this.#outbox.flush(computer.stored.id, (payload) => computer.link.call(SEND_MESSAGE, payload));
    }
    if (copy) await moves.copyFrom(place);
    await this.#updateWhenIdle(computer, moves);
  }

  async #updateWhenIdle(computer: RunningComputer, moves: BotMoves): Promise<void> {
    if (computer.update !== "waiting" || computer.updating || moves.busy() || computer.link.state !== "online") return;
    computer.updating = true;
    try {
      await moves.alone(async () => {
        const before = computer.connections;
        const { state } = await this.#options.prepare(computer.stored.host, () => undefined);
        computer.update = UPDATE_OF[state];
        this.#publish();
        if (state === "busy") return;
        const deadline = Date.now() + BACK_ONLINE_MS;
        while (!computer.stopped && Date.now() < deadline) {
          if (computer.connections > before && computer.link.state === "online") return;
          await delay(BACK_ONLINE_PROBE_MS);
        }
      });
    } finally {
      computer.updating = false;
    }
  }

  settingsChangedHere(channel: string): void {
    if (!changesSharedSettings(channel)) return;
    void this.#settings
      .changedHere(channel)
      .catch((error: unknown) => logger.warn("A change of the settings could not be noted.", toLogValue(error)));
    this.settingsChanged(channel);
  }

  settingsChanged(channel: string): void {
    if (!changesSharedSettings(channel) || this.#settingsSoon) return;
    this.#settingsSoon = setTimeout(() => {
      this.#settingsSoon = null;
      for (const computer of this.#running.values()) this.#shareSettings(computer);
    }, SHARE_SETTINGS_AFTER_MS);
    this.#settingsSoon.unref();
  }

  #shareSettings(computer: RunningComputer): void {
    if (computer.link.state !== "online") return;
    void this.#settings
      .share(computer.stored.id, (channel, payload) => computer.link.call(channel, payload))
      .catch((error: unknown) =>
        logger.warn("The settings could not be shared with another computer.", toLogValue(error)),
      );
  }

  async #providerReady(place: MovePlace, provider: string): Promise<boolean> {
    const computer = this.#running.get(place.id);
    if (!computer) return true;
    const status = await computer.link.call(IPC_ENDPOINTS.agent.getStatus.channel, {
      serverId: LOCAL_SERVER_ID,
      payload: null,
    });
    if (!isDynamicRecord(status) || !Array.isArray(status.providers)) return false;
    return status.providers.some((row) => isDynamicRecord(row) && row.id === provider && row.state === "available");
  }

  async #readAllBots(): Promise<void> {
    await Promise.all(
      [...this.#running.values()]
        .filter(({ link }) => link.state === "online")
        .map((computer) => this.#readBots(computer)),
    );
  }

  async start(): Promise<void> {
    void removeOldFiles(this.#options.openedFilesPath).catch((error: unknown) =>
      logger.warn("Old files of other computers could not be removed.", toLogValue(error)),
    );
    try {
      await Promise.all([runCauseEffect(this.#store.load()), this.#outbox.load(), this.#settings.load()]);
    } catch (error) {
      this.#started = true;
      this.#loaded.resolve();
      throw error;
    }
    await this.#macSteps
      .load()
      .catch((error: unknown) => logger.warn("The decided steps on this Mac could not be read.", toLogValue(error)));
    for (const stored of this.#store.get().computers) this.#run(stored);
    this.#started = true;
    this.#loaded.resolve();
    this.#publish();
  }

  overview(): ComputersOverview {
    return {
      thisComputer: hostname().replace(/\.local$/u, ""),
      computers: [...this.#running.values()].map((computer) => this.#summary(computer)),
      available: this.#hosts.filter((host) => ![...this.#running.values()].some(({ stored }) => stored.host === host)),
      moves: this.#moves?.moves() ?? [],
      copies: this.#copies(),
      macSteps: [...this.#running.values()].flatMap(({ stored }) => this.#macSteps.steps(stored)),
    };
  }

  async list(): Promise<ComputersOverview> {
    [this.#hosts] = await Promise.all([knownSshHosts(), this.#loaded.promise]);
    return this.overview();
  }

  async add(input: AddComputerInput): Promise<ComputersOverview> {
    const host = input.host.trim();
    if (!isSshHost(host)) throw new Error(sourceText("error.connector.computerHostInvalid"));
    if ([...this.#running.values()].some((computer) => computer.stored.host === host)) return this.overview();
    const stored: StoredComputer = {
      id: `computer-${randomUUID()}`,
      name: input.name.trim() || host,
      host,
      bots: [],
      macSteps: "ask",
    };
    await this.#save([...this.#store.get().computers, stored]);
    this.#run(stored);
    return this.#publish();
  }

  async remove(id: string): Promise<ComputersOverview> {
    const computer = this.#running.get(id);
    if (!computer) return this.overview();
    if (computer.stored.bots.length > 0) throw new Error(sourceText("error.connector.computerHasBots"));
    await this.#save(this.#store.get().computers.filter((stored) => stored.id !== id));
    this.#running.delete(id);
    this.#macSteps.forgetComputer(id);
    this.#pages.forget(id);
    await this.#settings.forget(id);
    this.#stopOne(computer);
    return this.#publish();
  }

  reconnect(id: string): ComputersOverview {
    const computer = this.#running.get(id);
    if (computer) {
      computer.problem = null;
      computer.link.wake();
    }
    return this.#publish();
  }

  wakeAll(): void {
    for (const computer of this.#running.values()) computer.link.wake();
  }

  call(id: string, channel: string, payload: PhoneValue): Promise<PhoneValue> {
    const computer = this.#running.get(id);
    if (!computer) return Promise.reject(new Error(sourceText("error.connector.computerUnknown")));
    if (channel === SEND_MESSAGE) return this.#sendMessage(computer, payload);
    if (channel === DELETE_AGENT) return this.#deleteBot(computer, payload);
    return computer.link.call(channel, payload);
  }

  async #deleteBot(computer: RunningComputer, payload: PhoneValue): Promise<PhoneValue> {
    const answer = await computer.link.call(DELETE_AGENT, payload);
    const agentId = isDynamicRecord(payload) ? payload.payload : null;
    if (typeof agentId === "string")
      await this.#moves
        ?.deleteCopy(agentId, computer.stored.id)
        .catch((error: unknown) => logger.warn("The copy of a deleted bot stays for now.", toLogValue(error)));
    return answer;
  }

  async #sendMessage(computer: RunningComputer, payload: PhoneValue): Promise<PhoneValue> {
    const send = (message: PhoneValue) => computer.link.call(SEND_MESSAGE, message);
    const receipt = await this.#outbox.send(computer.stored.id, payload, send);
    if (computer.link.state === "online" && this.#outbox.waiting(computer.stored.id).length > 0)
      void this.#outbox
        .flush(computer.stored.id, send)
        .catch((error: unknown) => logger.warn("The waiting messages could not be sent.", toLogValue(error)));
    return receipt;
  }

  expectPage(id: string): void {
    this.#pages.expect(id);
  }

  file(id: string, request: LinkedFileRequest, limit?: number): Promise<LinkedFile> {
    const computer = this.#running.get(id);
    if (!computer) return Promise.reject(new Error(sourceText("error.connector.computerUnknown")));
    return fetchLinkedFile({
      host: computer.stored.host,
      call: (channel, payload) => computer.link.call(channel, payload),
      request,
      folder: join(this.#options.openedFilesPath, randomUUID()),
      ...(limit === undefined ? {} : { limit }),
    });
  }

  async resource(url: string, headers: Readonly<Record<string, string>>): Promise<Response | null> {
    for (const { link } of this.#running.values()) {
      if (link.state !== "online") continue;
      const response = await link.resource(url, headers).catch(() => null);
      if (response !== null && response.status < 400) return response;
      await response?.body?.cancel();
    }
    return null;
  }

  async stop(): Promise<void> {
    if (this.#safetyTimer) clearInterval(this.#safetyTimer);
    if (this.#settingsSoon) clearTimeout(this.#settingsSoon);
    for (const computer of this.#running.values()) this.#stopOne(computer);
    this.#running.clear();
    await this.#macSteps.dispose();
  }

  #run(stored: StoredComputer): void {
    const computer: RunningComputer = {
      stored,
      tunnel: null,
      installing: false,
      problem: null,
      reloads: 0,
      botsRead: false,
      botsUnread: false,
      staysOn: true,
      update: "current",
      updating: false,
      connections: 0,
      stopped: false,
      lookSoon: null,
      copySoon: false,
      link: new ComputerLink({
        name: stored.name,
        endpoint: () => this.#endpoint(computer),
        stateChanged: (state) => this.#stateChanged(computer, state),
        received: (channel, args) => this.#received(computer, channel, args),
        resynced: () => {
          computer.reloads += 1;
          this.#publish();
        },
        openAgents: () => [],
        unreachable: () => sourceText("error.connector.computerOffline", { name: computer.stored.name }),
      }),
    };
    this.#running.set(stored.id, computer);
    computer.link.start();
  }

  async #endpoint(computer: RunningComputer): Promise<LinkEndpoint> {
    computer.tunnel?.close();
    computer.tunnel = null;
    try {
      const install = await this.#options.prepare(computer.stored.host, () => {
        if (computer.installing) return;
        computer.installing = true;
        this.#publish();
      });
      if (computer.stopped) throw new Error("The computer was removed.");
      const tunnel = await openTunnel(computer.stored.host, install.port, () => {
        if (computer.tunnel === tunnel) computer.tunnel = null;
      });
      if (computer.stopped) {
        tunnel.close();
        throw new Error("The computer was removed.");
      }
      computer.tunnel = tunnel;
      computer.problem = null;
      computer.update = UPDATE_OF[install.state];
      computer.staysOn = install.staysOn;
      return { tunnelPort: tunnel.port, remotePort: install.port, session: install.session };
    } catch (error) {
      computer.problem = computerProblem(error, computer.stored.name);
      throw error;
    } finally {
      computer.installing = false;
    }
  }

  #stateChanged(computer: RunningComputer, state: LinkState): void {
    if (state !== "online") computer.botsRead = false;
    this.#publish();
    if (state !== "online") return;
    computer.connections += 1;
    void this.#readBots(computer);
    this.#lookAfter(computer);
  }

  async #readBots(computer: RunningComputer): Promise<void> {
    try {
      const agents = await computer.link.call(IPC_ENDPOINTS.agent.listAgents.channel, {
        serverId: LOCAL_SERVER_ID,
        payload: null,
      });
      await this.#botsChanged(computer, decodeBots(agents));
      computer.botsRead = true;
      computer.botsUnread = false;
      this.#publish();
    } catch (error) {
      computer.botsUnread = true;
      logger.warn("The bots of another computer could not be read.", toLogValue(error));
      if (computer.link.state === "online") this.#lookSoon(computer, LOOK_AGAIN_MS, false);
    }
  }

  async #forgetBot(agentId: string): Promise<void> {
    for (const computer of this.#running.values())
      if (computer.stored.bots.some((bot) => bot.id === agentId))
        await this.#botsChanged(
          computer,
          computer.stored.bots.filter((bot) => bot.id !== agentId),
        );
  }

  async #botsChanged(computer: RunningComputer, bots: ComputerBot[]): Promise<void> {
    if (JSON.stringify(bots) === JSON.stringify(computer.stored.bots)) return;
    computer.stored = { ...computer.stored, bots };
    this.#publish();
    await this.#save(
      this.#store.get().computers.map((stored) => (stored.id === computer.stored.id ? { ...stored, bots } : stored)),
    );
  }

  #lookSoon(computer: RunningComputer, afterMs: number, copy: boolean): void {
    computer.copySoon ||= copy;
    if (computer.lookSoon) return;
    computer.lookSoon = setTimeout(() => {
      const copies = computer.copySoon;
      computer.lookSoon = null;
      computer.copySoon = false;
      this.#lookAfter(computer, copies);
    }, afterMs);
    computer.lookSoon.unref();
  }

  #received(computer: RunningComputer, channel: string, args: readonly PhoneValue[]): void {
    if (channel === MAC_STEP_CHANNEL) {
      this.#macSteps.refresh(computer.stored.id);
      return;
    }
    if (channel === PAGE_CHANNEL) {
      this.#openPage(computer, args[0]);
      return;
    }
    this.settingsChanged(channel);
    if (!followsSelectedComputer(channel)) return;
    const scoped = args[0];
    if (
      channel === IPC_ENDPOINTS.agent.scopedEvent.channel &&
      isDynamicRecord(scoped) &&
      isDynamicRecord(scoped.event) &&
      scoped.event.type === "turn-completed"
    )
      this.#lookSoon(computer, COPY_AFTER_ANSWER_MS, true);
    if (
      channel === IPC_ENDPOINTS.agent.scopedEvent.channel &&
      isDynamicRecord(scoped) &&
      isDynamicRecord(scoped.event) &&
      scoped.event.type === "agents-changed"
    )
      void this.#botsChanged(computer, decodeBots(scoped.event.agents)).catch((error: unknown) =>
        logger.warn("The list of bots could not be saved.", toLogValue(error)),
      );
    this.#options.forwarded({ computerId: computer.stored.id, channel, args });
  }

  #openPage(computer: RunningComputer, address: unknown): void {
    const url = this.#pages.take(computer.stored.id, address);
    if (url === null) {
      logger.warn("Another computer asked for a page that nobody expected.", { computer: computer.stored.name });
      return;
    }
    void this.#options
      .openPage(url)
      .catch((error: unknown) => logger.warn("A page of another computer did not open.", toLogValue(error)));
  }

  #summary(computer: RunningComputer): ComputerSummary {
    const tries = computer.link.state === "connecting" && computer.problem !== null;
    const link: ComputerLinkState = tries ? "offline" : computer.link.state;
    const state: ComputerLinkState = computer.installing ? "installing" : link;
    const { id, name, host, bots, macSteps } = computer.stored;
    const waiting = this.#outbox.waiting(id).map(({ id: messageId, agentId, text, problem }) => ({
      id: messageId,
      agentId,
      text,
      problem,
    }));
    const problem = state === "online" ? null : computer.problem;
    const { reloads, update, staysOn } = computer;
    return { id, name, host, bots, waiting, macSteps, state, problem, reloads, update, staysOn };
  }

  #publish(): ComputersOverview {
    const overview = this.overview();
    const text = JSON.stringify(overview);
    if (!this.#started || text === this.#sent) return overview;
    this.#sent = text;
    this.#options.changed(overview);
    return overview;
  }

  #save(computers: StoredComputer[]): Promise<unknown> {
    return runCauseEffect(this.#store.update((current) => ({ ...current, computers })));
  }

  #stopOne(computer: RunningComputer): void {
    computer.stopped = true;
    if (computer.lookSoon) clearTimeout(computer.lookSoon);
    computer.lookSoon = null;
    computer.link.stop();
    computer.tunnel?.close();
    computer.tunnel = null;
  }
}
