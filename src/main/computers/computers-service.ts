import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
  type AddComputerInput,
  type ComputerBot,
  type ComputerEvent,
  type ComputerLinkState,
  type ComputerSummary,
  type ComputersOverview,
  IPC_ENDPOINTS,
  LOCAL_SERVER_ID,
} from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { runCauseEffect } from "../../backend/effect-boundary";
import { PreferenceStore } from "../preference-file";
import { ComputerLink, type LinkEndpoint, type LinkState } from "./computer-link";
import { isSshHost, openTunnel, type SshTunnel } from "./ssh";

const logger = createMarionLogger("computers");

export const COMPUTERS_FILE = "marion-computers-v1.json";

interface StoredComputer {
  id: string;
  name: string;
  host: string;
  bots: ComputerBot[];
}

interface StoredComputers {
  version: 1;
  computers: StoredComputer[];
}

export interface RemoteInstall {
  port: number;
  session: string;
}

export interface ComputersServiceOptions {
  path: string;
  prepare: (host: string, copying: () => void) => Promise<RemoteInstall>;
  changed: (overview: ComputersOverview) => void;
  forwarded: (event: ComputerEvent) => void;
}

interface RunningComputer {
  stored: StoredComputer;
  link: ComputerLink;
  tunnel: SshTunnel | null;
  installing: boolean;
  problem: string | null;
}

function decodeBot(value: unknown): ComputerBot | null {
  if (!isDynamicRecord(value) || typeof value.id !== "string" || typeof value.name !== "string") return null;
  return { id: value.id, name: value.name, avatarUrl: typeof value.avatarUrl === "string" ? value.avatarUrl : null };
}

function decodeBots(value: unknown): ComputerBot[] {
  return Array.isArray(value) ? value.map(decodeBot).filter((bot) => bot !== null) : [];
}

function decodeStored(value: unknown): StoredComputers | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.computers)) return null;
  const computers: StoredComputer[] = [];
  for (const entry of value.computers) {
    if (!isDynamicRecord(entry)) return null;
    const { id, name, host } = entry;
    if (typeof id !== "string" || typeof name !== "string" || typeof host !== "string" || !isSshHost(host)) return null;
    computers.push({ id, name, host, bots: decodeBots(entry.bots) });
  }
  return { version: 1, computers };
}

export class ComputersService {
  readonly #options: ComputersServiceOptions;
  readonly #store: PreferenceStore<StoredComputers>;
  readonly #running = new Map<string, RunningComputer>();

  constructor(options: ComputersServiceOptions) {
    this.#options = options;
    this.#store = new PreferenceStore({
      path: options.path,
      defaultValue: { version: 1, computers: [] },
      decode: decodeStored,
    });
  }

  async start(): Promise<void> {
    await runCauseEffect(this.#store.load());
    for (const stored of this.#store.get().computers) this.#run(stored);
  }

  overview(): ComputersOverview {
    return {
      thisComputer: hostname().replace(/\.local$/u, ""),
      computers: [...this.#running.values()].map((computer) => this.#summary(computer)),
    };
  }

  async add(input: AddComputerInput): Promise<ComputersOverview> {
    const host = input.host.trim();
    if (!isSshHost(host)) throw new Error(sourceText("error.connector.computerHostInvalid"));
    if ([...this.#running.values()].some((computer) => computer.stored.host === host)) return this.overview();
    const stored: StoredComputer = { id: `computer-${randomUUID()}`, name: input.name.trim() || host, host, bots: [] };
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
    this.#stopOne(computer);
    return this.#publish();
  }

  reconnect(id: string): ComputersOverview {
    this.#running.get(id)?.link.wake();
    return this.overview();
  }

  wakeAll(): void {
    for (const computer of this.#running.values()) computer.link.wake();
  }

  call(id: string, channel: string, payload: PhoneValue): Promise<PhoneValue> {
    const computer = this.#running.get(id);
    if (!computer) return Promise.reject(new Error(sourceText("error.connector.computerUnknown")));
    return computer.link.call(channel, payload);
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

  stop(): void {
    for (const computer of this.#running.values()) this.#stopOne(computer);
    this.#running.clear();
  }

  #run(stored: StoredComputer): void {
    const computer: RunningComputer = {
      stored,
      tunnel: null,
      installing: false,
      problem: null,
      link: new ComputerLink({
        name: stored.name,
        endpoint: () => this.#endpoint(computer),
        stateChanged: (state) => this.#stateChanged(computer, state),
        received: (channel, args) => this.#received(computer, channel, args),
        resynced: () => undefined,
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
      const tunnel = await openTunnel(computer.stored.host, install.port, () => {
        if (computer.tunnel === tunnel) computer.tunnel = null;
      });
      computer.tunnel = tunnel;
      computer.problem = null;
      return { tunnelPort: tunnel.port, remotePort: install.port, session: install.session };
    } catch (error) {
      computer.problem = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      computer.installing = false;
    }
  }

  #stateChanged(computer: RunningComputer, state: LinkState): void {
    this.#publish();
    if (state === "online") void this.#readBots(computer);
  }

  async #readBots(computer: RunningComputer): Promise<void> {
    try {
      const agents = await computer.link.call(IPC_ENDPOINTS.agent.listAgents.channel, {
        serverId: LOCAL_SERVER_ID,
        payload: null,
      });
      await this.#botsChanged(computer, decodeBots(agents));
    } catch (error) {
      logger.warn("The bots of another computer could not be read.", toLogValue(error));
    }
  }

  async #botsChanged(computer: RunningComputer, bots: ComputerBot[]): Promise<void> {
    if (JSON.stringify(bots) === JSON.stringify(computer.stored.bots)) return;
    computer.stored = { ...computer.stored, bots };
    this.#publish();
    await this.#save(
      this.#store.get().computers.map((stored) => (stored.id === computer.stored.id ? { ...stored, bots } : stored)),
    );
  }

  #received(computer: RunningComputer, channel: string, args: readonly PhoneValue[]): void {
    const scoped = args[0];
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

  #summary(computer: RunningComputer): ComputerSummary {
    const state: ComputerLinkState = computer.installing ? "installing" : computer.link.state;
    const { id, name, host, bots } = computer.stored;
    return { id, name, host, bots, state, problem: state === "online" ? null : computer.problem };
  }

  #publish(): ComputersOverview {
    const overview = this.overview();
    this.#options.changed(overview);
    return overview;
  }

  #save(computers: StoredComputer[]): Promise<unknown> {
    return runCauseEffect(this.#store.update((current) => ({ ...current, computers })));
  }

  #stopOne(computer: RunningComputer): void {
    computer.link.stop();
    computer.tunnel?.close();
    computer.tunnel = null;
  }
}
