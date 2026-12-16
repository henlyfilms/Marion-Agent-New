import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { type PhoneIpcEvent, phoneTransport } from "./transport";

const PHONE_LOCAL_CHANNELS: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.dynamicIsland.publishPresentation.channel,
  IPC_ENDPOINTS.agentDock.publishPresentation.channel,
  IPC_ENDPOINTS.browserDock.publishPresentation.channel,
]);

type Listener = (event: PhoneIpcEvent, ...args: unknown[]) => void;

interface PhoneIpcRenderer {
  invoke(channel: string, ...args: PhoneValue[]): Promise<PhoneValue>;
  on(channel: string, listener: Listener): PhoneIpcRenderer;
  removeListener(channel: string, listener: Listener): PhoneIpcRenderer;
}

export const ipcRenderer: PhoneIpcRenderer = {
  invoke(channel: string, ...args: PhoneValue[]): Promise<PhoneValue> {
    if (PHONE_LOCAL_CHANNELS.has(channel)) return Promise.resolve(undefined);
    return phoneTransport.call(channel, args[0]);
  },
  on(channel: string, listener: Listener): PhoneIpcRenderer {
    phoneTransport.on(channel, listener);
    return ipcRenderer;
  },
  removeListener(channel: string, listener: Listener): PhoneIpcRenderer {
    phoneTransport.off(channel, listener);
    return ipcRenderer;
  },
};

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown): void {
    Object.defineProperty(window, key, { value: api, configurable: false, enumerable: true, writable: false });
  },
  executeInMainWorld(): never {
    throw new Error("executeInMainWorld is not available on the phone.");
  },
};

export const webUtils = {
  getPathForFile(): string {
    return "";
  },
};
