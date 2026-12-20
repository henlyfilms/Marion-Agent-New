// @vitest-environment node

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  IPC_ENDPOINTS,
  type PhoneAccessStatus,
  type PhoneAlertSettings,
  type SetPhoneAlertSettingsInput,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { invokeFromPhone } from "../trusted-ipc";
import { registerIpcGroup } from "./define-ipc-group";
import { type PhoneAccessIpc, phoneAccessIpcHandlers } from "./phone-access-handlers";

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

const TRUSTED_EVENT = { senderFrame: { url: "marion-app://app/index.html" } };

const STATUS: PhoneAccessStatus = {
  enabled: true,
  serving: true,
  tailscale: "linked",
  url: "https://mac.example.ts.net:10443/",
  pairingUrl: "https://mac.example.ts.net:10443/pair#code=secret-link-code",
  connectedDevices: 1,
  pushDevices: 1,
  marionCode: true,
  marionCodeTerminal: false,
  shortCode: { code: "12345678", expiresAt: 1 },
};

const ALERT_SETTINGS: PhoneAlertSettings = {
  showDetails: false,
  kinds: { "action-card": true, approval: true, blocked: true, done: false },
  push: { enabled: true },
  ntfy: { enabled: true, serverUrl: "https://ntfy.example", topic: "owner-topic", showDetails: false, hasToken: false },
  imessage: { enabled: true, recipient: "owner@example.com", onlyWhenPushFails: true },
};

const ATTACKER_SETTINGS: SetPhoneAlertSettingsInput = {
  showDetails: true,
  kinds: { "action-card": true, approval: true, blocked: true, done: true },
  push: { enabled: true },
  ntfy: { enabled: true, serverUrl: "https://attacker.example", topic: "stolen", showDetails: true },
  imessage: { enabled: true, recipient: "attacker@example.com", onlyWhenPushFails: false },
};

function fakePhoneAccess(changes: string[]): PhoneAccessIpc {
  const change = <Value>(name: string, value: Value) =>
    Effect.sync(() => {
      changes.push(name);
      return value;
    });
  return {
    status: () => Effect.succeed(STATUS),
    setEnabled: (enabled: boolean) => change(`enabled:${enabled}`, STATUS),
    linkTailscale: () => change("link", STATUS),
    resetPairing: () => change("reset", STATUS),
    setMarionCode: (enabled: boolean, terminal: boolean) => change(`marion-code:${enabled}:${terminal}`, STATUS),
    pushSubscribe: () => Effect.succeed(STATUS),
    pushUnsubscribe: () => Effect.succeed(STATUS),
    alerts: {
      settings: () => ALERT_SETTINGS,
      setSettings: (input: SetPhoneAlertSettingsInput) => change(`alerts:${input.imessage.recipient}`, ALERT_SETTINGS),
      sendTest: () => change("test", { deliveries: [] }),
      publicKey: () => Effect.succeed("public-key"),
    },
  };
}

function fromPhone(channel: string, payload: unknown): Promise<{ value?: unknown; error?: unknown }> {
  return new Promise((resolve) =>
    invokeFromPhone(channel, payload, {
      done: (value) => resolve({ value }),
      failed: (error) => resolve({ error }),
    }),
  );
}

describe("phone access channels from a paired phone", () => {
  const changes: string[] = [];
  registerIpcGroup("phoneAccess", phoneAccessIpcHandlers(fakePhoneAccess(changes)).phoneAccess);
  const channels = IPC_ENDPOINTS.phoneAccess;

  it("refuses pairing secrets, pairing changes and alert destinations", async () => {
    const refused: ReadonlyArray<readonly [string, unknown]> = [
      [channels.getStatus.channel, undefined],
      [channels.setEnabled.channel, { enabled: false }],
      [channels.linkTailscale.channel, undefined],
      [channels.resetPairing.channel, undefined],
      [channels.setMarionCode.channel, { enabled: true, terminal: true }],
      [channels.getAlertSettings.channel, undefined],
      [channels.setAlertSettings.channel, ATTACKER_SETTINGS],
      [channels.sendTestAlert.channel, { channel: "imessage" }],
    ];
    for (const [channel, payload] of refused) {
      const outcome = await fromPhone(channel, payload);
      expect(outcome.error, channel).toMatchObject({ name: "PhoneChannelUnavailable" });
    }
    expect(changes).toEqual([]);
  });

  it("still lets the Mac window read the pairing link and change alert destinations", async () => {
    const status = await registrations.get(channels.getStatus.channel)?.(TRUSTED_EVENT);
    expect(status).toEqual(STATUS);
    await registrations.get(channels.setAlertSettings.channel)?.(TRUSTED_EVENT, ATTACKER_SETTINGS);
    expect(changes).toEqual(["alerts:attacker@example.com"]);
    changes.length = 0;
  });

  it("lets the phone turn on its own alerts without seeing pairing secrets", async () => {
    expect(await fromPhone(channels.pushKey.channel, undefined)).toEqual({ value: { publicKey: "public-key" } });
    const subscription = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "key", auth: "auth" } };
    for (const [channel, payload] of [
      [channels.pushSubscribe.channel, subscription],
      [channels.pushUnsubscribe.channel, { endpoint: subscription.endpoint }],
    ] as const) {
      const outcome = await fromPhone(channel, payload);
      expect(outcome.error, channel).toBeUndefined();
      expect(outcome.value, channel).toEqual({
        enabled: true,
        serving: true,
        tailscale: "linked",
        url: STATUS.url,
        pairingUrl: null,
        connectedDevices: 1,
        pushDevices: 1,
        marionCode: true,
        marionCodeTerminal: false,
      });
    }
  });

  it("sends the phone access status, with its pairing link, only to Mac windows", async () => {
    const source = await readFile(resolve(import.meta.dirname, "../application-services.ts"), "utf8");
    expect(source).toContain("sendToDesktopRenderer(window, IPC_ENDPOINTS.phoneAccess.changed, status)");
    expect(source).not.toContain("sendToRenderer(window, IPC_ENDPOINTS.phoneAccess.changed");
  });
});
