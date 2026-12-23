import {
  EMPTY_GMAIL_STATUS,
  GMAIL_LIMITS,
  type GmailAccount,
  type GmailConnectInput,
  type GmailConnectorStatus,
} from "@marion/contracts/ipc";
import { GmailConnectorPanel } from "@marion/ui/features/settings/GmailConnectorPanel";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { createMockGmailConnector } from "../../preview/mock-gmail-connector";
import { createGmailConnector } from "./gmail-connector";
import type { GmailConnectorPort } from "./gmail-connector-port";

const AGENTS = ["Ada", "Lin"].map((name) => ({
  id: `agent-${name.toLowerCase()}`,
  name,
  avatarSeed: name,
  avatarHue: null,
  avatarUrl: null,
}));

afterEach(cleanup);

function open(changes: Partial<GmailConnectorPort> = {}) {
  const port: GmailConnectorPort = {
    ...createMockGmailConnector(),
    openUrl: vi.fn(async () => undefined),
    ...changes,
  };
  render(() => {
    const { detail } = createGmailConnector(
      () => port,
      () => AGENTS,
    );
    return detail.id === "gmail" ? <GmailConnectorPanel {...detail.props} /> : null;
  });
  return port;
}

const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name);

async function addAccount(address: string, appPassword = "abcd efgh ijkl mnop") {
  fireEvent.input(await screen.findByLabelText("Gmail address"), { target: { value: address } });
  fireEvent.input(input("App password"), { target: { value: appPassword } });
  await waitFor(() => expect(screen.getByRole("button", { name: "Connect Gmail" })).toBeEnabled());
  fireEvent.click(screen.getByRole("button", { name: "Connect Gmail" }));
}

it("connects two accounts, and clears the form only after each works", async () => {
  open();
  await addAccount("ada@gmail.com");
  expect(await screen.findByText("ada@gmail.com")).toBeVisible();
  await waitFor(() => expect(input("App password").value).toBe(""));
  expect(input("Gmail address").value).toBe("");
  expect(input("App password").type).toBe("password");
  await addAccount("bo@gmail.com");
  expect(await screen.findByText("bo@gmail.com")).toBeVisible();
  expect(screen.getByText("ada@gmail.com")).toBeVisible();
});

it("keeps what was typed and shows the reason when Google refuses", async () => {
  const connect = vi.fn(async (_input: GmailConnectInput): Promise<GmailConnectorStatus> => {
    throw new Error("Google refused the sign-in.");
  });
  open({ connect });
  await addAccount("ada@gmail.com");
  expect(await screen.findByText("Google refused the sign-in.")).toBeVisible();
  expect(input("Gmail address").value).toBe("ada@gmail.com");
  expect(input("App password").value).toBe("abcd efgh ijkl mnop");
  expect(connect).toHaveBeenCalledExactlyOnceWith({ address: "ada@gmail.com", appPassword: "abcd efgh ijkl mnop" });
});

it("shows a bad address at the address field, and asks nobody", async () => {
  const connect = vi.fn(async () => EMPTY_GMAIL_STATUS);
  open({ connect });
  await addAccount("ada@gmail");
  const message = await screen.findByText(/not a full Gmail address/u);
  expect(input("Gmail address")).toHaveAttribute("aria-describedby", message.id);
  expect(input("App password")).not.toHaveAttribute("aria-describedby", message.id);
  expect(connect).not.toHaveBeenCalled();
});

const accountsAtLimit = (state: GmailAccount["state"]): GmailAccount[] =>
  Array.from({ length: GMAIL_LIMITS.accounts }, (_, index) => ({
    id: `a${index}`,
    address: `a${index}@gmail.com`,
    state: index === 0 ? state : "connected",
    checkedAt: null,
  }));

it.each(["refused", "no-password"] as const)("lets the owner repair a %s account at the limit", async (state) => {
  open({ status: async () => ({ ...EMPTY_GMAIL_STATUS, accounts: accountsAtLimit(state) }) });
  expect(await screen.findByText("a0@gmail.com")).toBeVisible();
  expect(input("App password")).toBeVisible();
});

it("hides the form at the limit when each account works, and shows an Inbox-only account", async () => {
  const accounts = accountsAtLimit("connected").map((account, index) =>
    index === 0 ? { ...account, inboxOnly: true } : account,
  );
  open({ status: async () => ({ ...EMPTY_GMAIL_STATUS, accounts }) });
  expect(await screen.findAllByText(/Only the Inbox is read/u)).toHaveLength(1);
  expect(screen.queryByLabelText("App password")).toBeNull();
});

it("can check and disconnect other accounts while one check runs", async () => {
  const answers: (() => void)[] = [];
  const mock = createMockGmailConnector();
  const check = vi.fn(async (input: { accountId: string }) => {
    await new Promise<void>((resolve) => answers.push(resolve));
    return mock.check(input);
  });
  open({ ...mock, check });
  await addAccount("ada@gmail.com");
  await screen.findByText("ada@gmail.com");
  await waitFor(() => expect(input("App password").value).toBe(""));
  await addAccount("bo@gmail.com");
  const checkButton = (name: string) => screen.findByRole("button", { name: `Check ${name}@gmail.com again` });
  fireEvent.click(await checkButton("ada"));
  await waitFor(async () => expect(await checkButton("ada")).toHaveAttribute("aria-busy", "true"));
  fireEvent.click(await checkButton("bo"));
  await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  const disconnect = screen.getByRole("button", { name: "Disconnect ada@gmail.com" });
  expect(disconnect).toBeEnabled();
  fireEvent.click(disconnect);
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(screen.queryByText("ada@gmail.com")).toBeNull());
  for (const answer of answers) answer();
  await waitFor(async () => expect(await checkButton("bo")).not.toHaveAttribute("aria-busy"));
  expect(screen.queryByText("ada@gmail.com")).toBeNull();
});

it("disconnects only after a confirmation", async () => {
  open();
  await addAccount("ada@gmail.com");
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect ada@gmail.com" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(screen.getByText("ada@gmail.com")).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(screen.queryByText("ada@gmail.com")).toBeNull());
});

it("starts with every bot off, and keeps two fast changes", async () => {
  const saves: { agentIds: string[]; answer: (status: GmailConnectorStatus) => void }[] = [];
  open({
    setAgents: ({ agentIds }) =>
      new Promise((resolve) => {
        saves.push({ agentIds, answer: resolve });
      }),
  });
  const ada = await screen.findByRole("switch", { name: "Ada" });
  const lin = screen.getByRole("switch", { name: "Lin" });
  expect(ada).not.toBeChecked();
  expect(lin).not.toBeChecked();
  fireEvent.click(ada);
  await waitFor(() => expect(ada).toBeChecked());
  fireEvent.click(lin);
  await waitFor(() => expect(lin).toBeChecked());
  expect(saves.map((save) => save.agentIds)).toEqual([["agent-ada"], ["agent-ada", "agent-lin"]]);
  for (const save of saves) save.answer({ ...EMPTY_GMAIL_STATUS, agentIds: save.agentIds });
  await waitFor(() => expect(ada).toBeChecked());
  expect(lin).toBeChecked();
});

it("puts a switch back when the change is not saved, and opens the Google page", async () => {
  const port = open({ setAgents: () => Promise.reject(new Error("No disk.")) });
  const ada = await screen.findByRole("switch", { name: "Ada" });
  fireEvent.click(ada);
  await waitFor(() => expect(ada).not.toBeChecked());
  fireEvent.click(screen.getByRole("button", { name: "Open App passwords" }));
  expect(port.openUrl).toHaveBeenCalledWith("https://myaccount.google.com/apppasswords");
});
