// @vitest-environment node

import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeFromPhone } from "../trusted-ipc";
import { computersIpcHandlers } from "./computers-handlers";
import { registerIpcGroup } from "./define-ipc-group";

const { registrations } = vi.hoisted(() => ({
  registrations: new Map<string, (event: unknown, ...arguments_: unknown[]) => unknown>(),
}));

vi.mock("electron", () => ({
  app: { isPackaged: false },
  ipcMain: {
    handle(channel: string, listener: (event: unknown, ...arguments_: unknown[]) => unknown) {
      registrations.set(channel, listener);
    },
  },
}));

const OWN_WINDOW = 1;
const OTHER_PAGE = 2;
const CALL = IPC_ENDPOINTS.computers.call.channel;
const { vault, agent, phoneAccess, providers } = IPC_ENDPOINTS;
const CLOSED_FOR_PHONES = [vault.reveal, vault.reset, vault.hostReset, phoneAccess.getStatus, phoneAccess.setEnabled];

const call = vi.fn(async () => "answer");
const expectPage = vi.fn();
const unused = () => {
  throw new Error("This test does not use it.");
};

registerIpcGroup(
  "computers",
  computersIpcHandlers(
    {
      call,
      expectPage,
      list: unused,
      add: unused,
      remove: unused,
      reconnect: unused,
      planMove: unused,
      moveBot: unused,
      restoreBot: unused,
      keepBotHere: unused,
      deleteCopy: unused,
      dismissMove: unused,
      dismissMessage: unused,
      setMacSteps: unused,
      answerMacStep: unused,
      stopMacStep: unused,
    },
    new Map(),
    () => new Set([OWN_WINDOW]),
  ).computers,
);

async function fromWindow(id: number, channel: string): Promise<string> {
  const event = { senderFrame: { url: "marion-app://app/index.html" }, sender: { id } };
  return String(await registrations.get(CALL)?.(event, { computerId: "laptop", channel, payload: undefined }));
}

function fromPhone(channel: string): Promise<string> {
  return new Promise((done, failed) =>
    invokeFromPhone(
      CALL,
      { computerId: "laptop", channel, payload: undefined },
      { done: (value) => done(String(value)), failed },
    ),
  );
}

beforeEach(() => {
  call.mockClear();
  expectPage.mockClear();
});

describe("a call to another computer", () => {
  it.each(CLOSED_FOR_PHONES.map(({ channel }) => channel))(
    "runs %s only for a window of the owner",
    async (channel) => {
      await expect(fromPhone(channel)).rejects.toThrow();
      await expect(fromWindow(OTHER_PAGE, channel)).rejects.toThrow();
      expect(call).not.toHaveBeenCalled();
      await expect(fromWindow(OWN_WINDOW, channel)).resolves.toBe("answer");
    },
  );

  it("stays open for the chats of a phone", async () => {
    await expect(fromPhone(agent.listAgents.channel)).resolves.toBe("answer");
  });

  it("never leaves the Mac for a setting that the Mac decides, or for a file dialog", async () => {
    const { app } = IPC_ENDPOINTS;
    for (const { channel } of [app.setFullAccessPreference, app.changeUniversalMemories, vault.importCsv])
      await expect(fromWindow(OWN_WINDOW, channel)).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });

  it("lets the other computer open a page only after a press in a window of the owner", async () => {
    await fromPhone(providers.connectProvider.channel);
    await fromWindow(OWN_WINDOW, agent.listAgents.channel);
    expect(expectPage).not.toHaveBeenCalled();
    await fromWindow(OWN_WINDOW, providers.connectProvider.channel);
    expect(expectPage).toHaveBeenCalledExactlyOnceWith("laptop");
  });
});
