import type { PhoneAlertSettings, SetPhoneAlertSettingsInput } from "@marion/contracts/ipc";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaticI18nProvider } from "../../i18n-context";
import type { SettingsPort } from "./settings-port";
import { UrgentAlertsSection } from "./UrgentAlertsSection";

type AlertPort = Pick<
  SettingsPort["phoneAccess"],
  "getStatus" | "onChanged" | "getAlertSettings" | "setAlertSettings" | "sendTestAlert"
>;

const TOPIC_REFUSED = "Enter a topic with only letters, numbers, - and _.";
let stored: PhoneAlertSettings;
let tests: string[];
let failNext: boolean;

function store(input: SetPhoneAlertSettingsInput): PhoneAlertSettings {
  const { token, ...ntfy } = input.ntfy;
  return { ...input, ntfy: { ...ntfy, hasToken: token === undefined ? stored.ntfy.hasToken : token !== null } };
}

beforeEach(() => {
  tests = [];
  failNext = false;
  stored = {
    showDetails: true,
    kinds: { "action-card": true, approval: true, blocked: true, done: true },
    push: { enabled: true },
    ntfy: { enabled: false, serverUrl: "https://ntfy.sh", topic: "", showDetails: false, hasToken: false },
    imessage: { enabled: false, recipient: "", onlyWhenPushFails: true },
  };
  const phoneAccess: AlertPort = {
    getStatus: async () => ({
      enabled: false,
      serving: false,
      tailscale: "linked",
      url: null,
      pairingUrl: null,
      connectedDevices: 0,
      pushDevices: 0,
      marionCode: true,
      marionCodeTerminal: false,
    }),
    onChanged: () => () => undefined,
    getAlertSettings: async () => structuredClone(stored),
    setAlertSettings: async (input) => {
      if (failNext) {
        failNext = false;
        throw new Error("The disk is full.");
      }
      if (input.ntfy.topic.includes(" "))
        throw new Error(`Error invoking remote method 'phone-access:set-alert-settings': Error: ${TOPIC_REFUSED}`);
      stored = store(input);
      return structuredClone(stored);
    },
    sendTestAlert: async ({ channel }) => {
      tests.push(channel);
      return { deliveries: [{ channel, outcome: "sent", devices: 1, detail: null }] };
    },
  };
  vi.stubGlobal("marion", { phoneAccess });
});

afterEach(() => vi.unstubAllGlobals());

function open() {
  render(() => (
    <StaticI18nProvider locale="en">
      <UrgentAlertsSection />
    </StaticI18nProvider>
  ));
}

async function type(name: string, text: string): Promise<HTMLElement> {
  const input = await screen.findByRole("textbox", { name });
  fireEvent.input(input, { target: { value: text } });
  return input;
}

it("saves each switch at once, also when two are pressed quickly", async () => {
  open();
  fireEvent.click(await screen.findByRole("switch", { name: "Approvals" }));
  fireEvent.click(screen.getByRole("switch", { name: "Finished work" }));
  await vi.waitFor(() => expect(stored.kinds).toMatchObject({ approval: false, blocked: true, done: false }));
  cleanup();
  open();
  expect(await screen.findByRole("switch", { name: "Approvals" })).not.toBeChecked();
});

it("puts a switch back and shows the error when the save fails", async () => {
  open();
  const approvals = await screen.findByRole("switch", { name: "Approvals" });
  failNext = true;
  fireEvent.click(approvals);
  expect(await screen.findByRole("alert")).toHaveTextContent("The disk is full.");
  await vi.waitFor(() => expect(approvals).toBeChecked());
});

it("saves text on Enter and on blur, then lets the channel switch on", async () => {
  open();
  const topic = await type("Topic", "");
  const ntfy = screen.getByRole("switch", { name: "ntfy" });
  fireEvent.click(ntfy);
  expect(await screen.findByRole("alert")).toHaveTextContent(TOPIC_REFUSED);
  expect(ntfy).not.toBeChecked();
  await vi.waitFor(() => expect(topic).toHaveFocus());

  await type("Topic", " marion-test ");
  fireEvent.keyDown(topic, { key: "Enter" });
  await vi.waitFor(() => expect(stored.ntfy.topic).toBe("marion-test"));
  fireEvent.click(ntfy);
  await vi.waitFor(() => expect(stored.ntfy.enabled).toBe(true));

  fireEvent.blur(await type("Send to", "owner@example.com"));
  await vi.waitFor(() => expect(stored.imessage.recipient).toBe("owner@example.com"));
});

it("keeps a refused text with its error, sends no test, and loses nothing after the owner leaves", async () => {
  open();
  fireEvent.blur(await type("Topic", "two words"));
  expect(await screen.findByRole("alert")).toHaveTextContent(TOPIC_REFUSED);
  const ntfyTest = screen.getAllByRole("button", { name: "Send test alert" })[1];
  if (!ntfyTest) throw new Error("The ntfy test button is missing.");
  fireEvent.click(ntfyTest);
  await vi.waitFor(() => expect(ntfyTest).toBeEnabled());
  expect(tests).toEqual([]);

  cleanup();
  open();
  expect(await screen.findByRole("textbox", { name: "Topic" })).toHaveValue("two words");
  expect(await screen.findByRole("alert")).toHaveTextContent(TOPIC_REFUSED);

  await type("Topic", "two-words");
  cleanup();
  await vi.waitFor(() => expect(stored.ntfy.topic).toBe("two-words"));
});
