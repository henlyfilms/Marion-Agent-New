import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { followsSelectedComputer, needsOwnWindow } from "@marion/contracts/computer-routing";
import { IPC_ENDPOINTS, type PhoneAccessStatus } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { PhoneAccessIpc } from "../ipc/phone-access-handlers";
import {
  type PhoneLocalChannel,
  type PhoneResyncEvent,
  PhoneServer,
  type PhoneServerOptions,
} from "../phone-access/phone-server";
import { PAGE_CHANNEL } from "./expected-pages";
import { FILE_CHANNEL } from "./linked-file";
import { MAC_STEP_CHANNEL } from "./mac-step-channel";
import { MOVE_CHANNEL } from "./move-channel";
import { sharedFromTheMac } from "./shared-settings";

export const COMPUTER_LINK_FILE = "computer-link-v1.json";

export interface ComputerLinkFile {
  version: 1;
  pid: number;
  port: number;
  session: string;
  appVersion: string;
}

export interface LinkServerOptions {
  userDataDirectory: string;
  rendererDirectory: string;
  appVersion: string;
  invoke: PhoneServerOptions["invoke"];
  fetchResource: PhoneServerOptions["fetchResource"];
  resync: (agentIds: readonly string[]) => Promise<readonly PhoneResyncEvent[]>;
  move: () => PhoneLocalChannel;
  file: PhoneLocalChannel;
  macStep: PhoneLocalChannel;
  phoneAccess: Pick<PhoneAccessIpc, "status" | "setEnabled" | "linkTailscale" | "resetPairing">;
  working: () => boolean;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function phoneSharingChannels(access: LinkServerOptions["phoneAccess"]): ReadonlyMap<string, PhoneLocalChannel> {
  const { phoneAccess } = IPC_ENDPOINTS;
  const setEnabled = (payload: unknown): Promise<PhoneAccessStatus> => {
    if (!isDynamicRecord(payload) || typeof payload.enabled !== "boolean")
      throw new Error("Phone access needs an on or off value.");
    return runCauseEffect(access.setEnabled(payload.enabled));
  };
  return new Map<string, PhoneLocalChannel>([
    [phoneAccess.getStatus.channel, () => runCauseEffect(access.status())],
    [phoneAccess.setEnabled.channel, async (payload) => setEnabled(payload)],
    [phoneAccess.linkTailscale.channel, () => runCauseEffect(access.linkTailscale())],
    [phoneAccess.resetPairing.channel, () => runCauseEffect(access.resetPairing())],
  ]);
}

export class LinkServer {
  readonly #options: LinkServerOptions;
  readonly #server: PhoneServer;
  readonly #session = randomBytes(32).toString("base64url");

  constructor(options: LinkServerOptions) {
    this.#options = options;
    const expected = digest(this.#session);
    const phoneSharing = phoneSharingChannels(options.phoneAccess);
    this.#server = new PhoneServer({
      rendererDirectory: options.rendererDirectory,
      sessionMatches: (value) => timingSafeEqual(digest(value), expected),
      pair: () => null,
      invoke: (channel, payload, reply) => {
        if (channel === IPC_ENDPOINTS.computers.call.channel || needsOwnWindow(channel))
          reply.failed(new Error("A call from another computer cannot be sent on."));
        else options.invoke(channel, payload, reply);
      },
      fetchResource: options.fetchResource,
      clientsChanged: () => undefined,
      resync: options.resync,
      image: async () => null,
      working: options.working,
      localChannel: (channel) => {
        if (channel === MOVE_CHANNEL) return options.move();
        if (channel === MAC_STEP_CHANNEL) return options.macStep;
        return channel === FILE_CHANNEL ? options.file : (phoneSharing.get(channel) ?? null);
      },
    });
  }

  async start(): Promise<void> {
    const port = await this.#server.start(0);
    const file: ComputerLinkFile = {
      version: 1,
      pid: process.pid,
      port,
      session: this.#session,
      appVersion: this.#options.appVersion,
    };
    await runCauseEffect(writeJsonFileAtomically(this.#path(), file));
  }

  broadcast(channel: string, args: readonly unknown[]): void {
    if (followsSelectedComputer(channel) || sharedFromTheMac(channel)) this.#server.broadcast(channel, args);
  }

  openPage(url: string): void {
    this.#server.sendEach(PAGE_CHANNEL, () => [url]);
  }

  macStepsChanged(): void {
    this.#server.broadcast(MAC_STEP_CHANNEL, []);
  }

  async stop(): Promise<void> {
    await rm(this.#path(), { force: true });
    await this.#server.stop();
  }

  #path(): string {
    return join(this.#options.userDataDirectory, COMPUTER_LINK_FILE);
  }
}
