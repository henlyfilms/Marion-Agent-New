import type { BillingMail, BillingOverview, BillingWarning } from "@marion/contracts/ipc";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoryAppProviders } from "../../../stories/conversation-story-support";
import { createMockMarion } from "../../../stories/mock-marion";
import { AgentsProvider } from "../agents/agents-context";
import { PresenceProvider } from "../team/team-context";
import { AgentUsagePanel } from "./AgentUsagePanel";
import { BILLING_REFRESH_MS } from "./billing-controller";

let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion();
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), { matches: query.includes("prefers-reduced-motion"), media: query }),
  );
});

afterEach(() => {
  cleanup();
  mock.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const opened = { app: vi.fn(), life: vi.fn(), providers: vi.fn(), url: vi.fn(async () => undefined) };
const [covered, setCovered] = createSignal(false);

async function openBilling() {
  for (const spy of Object.values(opened)) spy.mockClear();
  setCovered(false);
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel
            serverId="local"
            hostName="This Mac"
            onBack={vi.fn()}
            covered={covered()}
            onOpenApp={opened.app}
            onOpenProviders={opened.providers}
            onOpenLifeSettings={opened.life}
            port={{ billing: mock.api.billing, agent: mock.api.agent, openUrl: opened.url }}
          />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
  const read = vi.spyOn(mock.api.billing, "overview");
  fireEvent.click(await screen.findByRole("tab", { name: "Billing" }));
  await waitFor(() => expect(read).toHaveBeenCalledWith({ refresh: true }));
  await screen.findByRole("region", { name: "Payments" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Refresh usage" })).not.toHaveAttribute("aria-busy", "true"),
  );
}

async function openWith(change: (overview: BillingOverview) => BillingOverview) {
  const overview = change(await mock.api.billing.overview({ refresh: false }));
  mock.api.billing.overview = async () => overview;
  await openBilling();
}

function region(name: string) {
  return within(screen.getByRole("region", { name }));
}

function row(section: string, text: string | RegExp) {
  const found = region(section)
    .getAllByRole("listitem")
    .find((item) => within(item).queryByText(text));
  if (!found) throw new Error(`${section} has no row with ${text}.`);
  return within(found);
}

async function dialog() {
  return within(await screen.findByRole("dialog"));
}

async function type(name: string, value: string) {
  fireEvent.input((await dialog()).getByLabelText(name), { target: { value } });
}

async function press(name: string) {
  fireEvent.click((await dialog()).getByRole("button", { name }));
}

async function closed() {
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
}

const EMPTY = (overview: BillingOverview): BillingOverview => ({
  ...overview,
  payments: [],
  warnings: [],
  life: { state: "not-set-up", readAt: null, found: 0 },
  receipts: { state: "not-set-up", accounts: [], inboxOnly: false, missed: false, readAt: null, unread: [] },
  totals: {
    monthUsd: null,
    yearUsd: null,
    allUsd: null,
    since: null,
    creditLeftUsd: null,
    creditMissing: ["claude-api"],
  },
});

const MAIL: BillingMail = {
  id: "mail-1",
  account: "owner@example.com",
  from: "billing@example.com",
  subject: "Your receipt",
  date: "2026-10-04",
  problem: "amount",
  service: "openai-api",
  amountUsd: 12.5,
};

it("asks for Marion Life and shows no amount when nothing was read", async () => {
  await openWith((overview) => ({
    ...EMPTY(overview),
    credits: overview.credits.map((credit) => ({ ...credit, boughtUsd: null, paidUsd: null, usedUsd: null })),
  }));
  const totals = region("What you pay");
  expect(totals.queryByText("$0.00")).toBeNull();
  expect(totals.getAllByText("–")).toHaveLength(4);
  expect(region("API credits").getAllByText("Bought: not known · Used: not known")).toHaveLength(3);
  expect(totals.queryByRole("button", { name: "Connect Gmail" })).toBeNull();
  fireEvent.click(totals.getByRole("button", { name: "Connect Marion Life" }));
  expect(opened.life).toHaveBeenCalledOnce();
  fireEvent.click(region("Connections").getByRole("button", { name: "Connect Gmail" }));
  expect(opened.app).toHaveBeenCalledWith("gmail");
  expect(screen.queryByRole("region", { name: "Warnings" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Mails to check" })).toBeNull();
});

it("shows an exact zero when the receipts were read and hold no payment", async () => {
  await openWith((overview) => ({
    ...EMPTY(overview),
    receipts: { ...overview.receipts, unread: [] },
    totals: { ...EMPTY(overview).totals, monthUsd: 0, yearUsd: 0, allUsd: 0 },
  }));
  expect(region("What you pay").getAllByText("$0.00")).toHaveLength(3);
});

it("shows only exact data", async () => {
  await openBilling();
  expect(document.body.textContent).not.toMatch(/estimat|confirm|list price/iu);
});

it("shows the totals with the first date and the credits that are not known", async () => {
  await openWith((overview) => ({
    ...overview,
    totals: {
      monthUsd: 99.14,
      yearUsd: 135.39,
      allUsd: 200.5,
      since: "2026-03-01",
      creditLeftUsd: 10.75,
      creditMissing: ["gemini-api"],
    },
  }));
  const totals = region("What you pay");
  for (const text of ["$99.14", "$135.39", "$200.50", "Since Mar 1, 2026", "$10.75", "Not known: Gemini API"])
    expect(totals.getAllByText(text)[0]).toBeVisible();
});

it("shows what each plan cost, its date and where the date comes from", async () => {
  await openBilling();
  const claude = row("Plans", "Claude");
  expect(claude.getByText("Max 5x")).toBeVisible();
  expect(claude.getByText(/^Paid \$99\.14 on /u)).toBeVisible();
  expect(claude.getByText("$99.14 a month")).toBeVisible();
  expect(claude.getByText("From a receipt")).toBeVisible();
  const chatgpt = row("Plans", "ChatGPT");
  expect(chatgpt.getByText(/^Ends .* It does not renew\.$/u)).toBeVisible();
  expect(chatgpt.getByText("From ChatGPT")).toBeVisible();
  expect(chatgpt.getByText(/^Last read on /u)).toBeVisible();
  expect(chatgpt.queryByText(/a month$/u)).toBeNull();
  const google = row("Plans", "Google AI");
  expect(google.getByText("Plan not known")).toBeVisible();
  expect(google.getByText(/\$507\.40 of use at API prices since/u)).toBeVisible();
  fireEvent.click(google.getByRole("button", { name: "Sign in to Google AI" }));
  expect(opened.providers).toHaveBeenCalledOnce();
});

it("saves a plan name that is not in the list, without a price", async () => {
  await openBilling();
  const save = vi.spyOn(mock.api.billing, "savePlan");
  fireEvent.click(screen.getByRole("button", { name: "Edit the Google AI plan" }));
  fireEvent.change((await dialog()).getByLabelText("Plan"), { target: { value: "other" } });
  await press("Save");
  expect(await screen.findByText("Enter the name of the plan.")).toBeVisible();
  await type("Plan name", "Google AI max 5x");
  await press("Save");
  await closed();
  expect(save).toHaveBeenCalledExactlyOnceWith({
    provider: "google",
    name: "Google AI max 5x",
    priceUsd: null,
    interval: "month",
    nextDate: null,
  });
  expect(row("Plans", "Google AI").getByText("Google AI max 5x")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Edit the Google AI plan" }));
  expect((await dialog()).getByLabelText("Plan name")).toHaveValue("Google AI max 5x");
});

it("shows what is bought, used and left for each API", async () => {
  await openBilling();
  const claude = row("API credits", "Claude API");
  expect(claude.getByText("$3.60 left")).toBeVisible();
  expect(claude.getByText("Bought $25.00 · Used $21.40")).toBeVisible();
  expect(claude.getByText("Purchases less reported use")).toBeVisible();
  const openai = row("API credits", "OpenAI API");
  expect(openai.getByText("$7.15 left")).toBeVisible();
  expect(openai.getByText("Bought $10.00 · Used: not known")).toBeVisible();
  expect(openai.getByText(/^You entered this on [^,]+, \d{4}$/u)).toBeVisible();
  const gemini = row("API credits", "Gemini API");
  expect(gemini.getByText("Left: not known")).toBeVisible();
  expect(gemini.getByText(/^Google gives no cost report/u)).toBeVisible();
  expect(gemini.queryByRole("button", { name: /key|Connect/u })).toBeNull();
});

it("shows the date of a credit that was worked out on an earlier day", async () => {
  await openWith((overview) => ({
    ...overview,
    credits: overview.credits.map((credit) => ({ ...credit, leftReadOn: "2026-02-03" })),
  }));
  expect(row("API credits", "Claude API").getByText("Purchases less reported use, on Feb 3, 2026")).toBeVisible();
});

it.each([
  ["refused", "The key was refused. Change the key.", "Change the Claude API key"],
  ["failed", "Could not read the use now. The last known data shows.", "Try to read Claude API again"],
  ["no-data", "The key works, but there is no cost data yet.", "Change the Claude API key"],
  ["no-key", "Connect an Admin key to read the use.", "Connect Claude API"],
] as const)("keeps the last exact credit and offers the fix when the report is %s", async (report, note, fix) => {
  await openWith((overview) => ({
    ...overview,
    credits: overview.credits.map((credit) => ({ ...credit, report, readAt: "2026-02-03T12:00:00.000Z" })),
  }));
  const claude = row("API credits", "Claude API");
  expect(claude.getByText("$3.60 left")).toBeVisible();
  expect(claude.getByText("Last read on Feb 3, 2026")).toBeVisible();
  expect(claude.getByText(note)).toBeVisible();
  expect(claude.getByRole("button", { name: fix })).toBeEnabled();
});

it("says each warning in words", async () => {
  const warnings: BillingWarning[] = [
    { kind: "low-credit", provider: "openai-api", leftUsd: 1.2 },
    { kind: "renews-soon", provider: "claude", date: "2026-10-09", amountUsd: 99.14 },
    { kind: "renews-soon", provider: "google", date: "2026-10-09", amountUsd: null },
    { kind: "ends-soon", provider: "chatgpt", date: "2026-10-10" },
    { kind: "no-receipt", provider: "google", date: "2026-10-01" },
    { kind: "changed", provider: "claude", date: "2026-09-09", change: "started", from: null, to: "Pro" },
    { kind: "changed", provider: "claude", date: "2026-09-10", change: "plan", from: "Pro", to: "Max 5x" },
    { kind: "changed", provider: "claude", date: "2026-09-11", change: "price", from: "$20.00", to: "$21.25" },
    { kind: "changed", provider: "chatgpt", date: "2026-09-12", change: "cancelled", from: null, to: null },
    { kind: "changed", provider: "chatgpt", date: "2026-09-13", change: "cancelled", from: "Plus", to: null },
    { kind: "changed", provider: "google", date: "2026-09-14", change: "started", from: null, to: "AI Pro" },
  ];
  await openWith((overview) => ({ ...overview, warnings }));
  expect(
    region("Warnings")
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "OpenAI API has $1.20 of credit left.",
    "Claude renews on Oct 9, 2026 for $99.14.",
    "Google AI renews on Oct 9, 2026.",
    "ChatGPT ends on Oct 10, 2026. It does not renew.",
    "Google AI: Expected a payment on Oct 1, 2026. No receipt found yet.",
    "Claude Pro started on Sep 9, 2026.",
    "The Claude plan changed from Pro to Max 5x on Sep 10, 2026.",
    "The Claude price changed from $20.00 to $21.25 on Sep 11, 2026.",
    "ChatGPT was cancelled on Sep 12, 2026.",
    "ChatGPT Plus was cancelled on Sep 13, 2026.",
    "Google AI Pro started on Sep 14, 2026.",
  ]);
});

it("keeps a key in the dialog only until it is saved, and removes a saved key", async () => {
  await openBilling();
  const save = vi.spyOn(mock.api.billing, "saveKey").mockRejectedValueOnce(new Error("refused"));
  fireEvent.click(screen.getByRole("button", { name: "Connect OpenAI API" }));
  expect((await dialog()).queryByRole("button", { name: "Remove key" })).toBeNull();
  await press("Save");
  expect(await screen.findByText("Paste the Admin key.")).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await type("Admin key", " test-key ");
  await press("Save");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect((await dialog()).getByLabelText("Admin key")).toHaveValue(" test-key ");
  expect((await dialog()).getByLabelText("Admin key")).toHaveAttribute("type", "password");
  await press("Save");
  await closed();
  expect(save).toHaveBeenLastCalledWith({ provider: "openai-api", key: "test-key" });
  fireEvent.click(await screen.findByRole("button", { name: "Change the OpenAI API key" }));
  expect((await dialog()).getByLabelText("Admin key")).toHaveValue("");
  await press("Remove key");
  await closed();
  expect(save).toHaveBeenLastCalledWith({ provider: "openai-api", key: null });
  expect(await screen.findByRole("button", { name: "Connect OpenAI API" })).toBeVisible();
});

it("opens the key pages in the browser", async () => {
  await openBilling();
  fireEvent.click(screen.getByRole("button", { name: "Change the Claude API key" }));
  await press("Open organization");
  await press("Open Admin keys");
  expect(opened.url.mock.calls).toEqual([
    ["https://platform.claude.com/settings/organization"],
    ["https://platform.claude.com/keys/admin-keys"],
  ]);
});

it("sets and clears a balance, and refuses a wrong amount", async () => {
  await openBilling();
  const save = vi.spyOn(mock.api.billing, "saveBalance");
  fireEvent.click(screen.getByRole("button", { name: "Set the Gemini API balance" }));
  expect((await dialog()).getByText("Find it in AI Studio > Billing.")).toBeVisible();
  expect((await dialog()).queryByRole("button", { name: "Clear balance" })).toBeNull();
  await press("Open the billing page");
  expect(opened.url).toHaveBeenCalledWith("https://aistudio.google.com/billing");
  for (const wrong of ["", "-5", "abc"]) {
    await type("Credit left in USD", wrong);
    await press("Save");
    expect(await screen.findByText("Enter an amount of 0 or more.")).toBeVisible();
  }
  expect(save).not.toHaveBeenCalled();
  await type("Credit left in USD", "$8.40");
  await press("Save");
  await closed();
  expect(row("API credits", "Gemini API").getByText("$8.40 left")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Set the Gemini API balance" }));
  await press("Clear balance");
  await closed();
  expect(save).toHaveBeenLastCalledWith({ provider: "gemini-api", balanceUsd: null });
  expect(row("API credits", "Gemini API").getByText("Left: not known")).toBeVisible();
});

it("shows units and no value for Colab", async () => {
  await openBilling();
  const colab = row("Cloud computers", "Google Colab");
  expect(colab.getByText("51 units used this month")).toBeVisible();
  expect(colab.getByText("1,107.1 units left")).toBeVisible();
  expect(colab.queryByText(/\$/u)).toBeNull();
});

it("shows the tax, the source and a refund of a payment, and edits a receipt", async () => {
  await openBilling();
  const receipt = row("Payments", "$99.14");
  expect(receipt.getByText("Receipt")).toBeVisible();
  expect(receipt.getByText("Includes $8.14 tax")).toBeVisible();
  expect(row("Payments", "-$20.00").getByText("Entered by you")).toBeVisible();
  expect(row("Payments", "$10.00").getByText("Pasted")).toBeVisible();
  const edit = vi.spyOn(mock.api.billing, "editPayment");
  fireEvent.click(receipt.getByRole("button", { name: /^Edit the Claude payment/u }));
  await type("Amount in USD", "$108.88");
  await press("Save");
  await closed();
  expect(edit).toHaveBeenCalledWith(expect.objectContaining({ id: "mock-1", service: "claude", amountUsd: 108.88 }));
  expect(region("Payments").getByText("$108.88")).toBeVisible();
});

it("adds each paid line of a pasted history and skips the rest", async () => {
  await openBilling();
  const add = vi.spyOn(mock.api.billing, "addPayments");
  fireEvent.click(region("Payments").getByRole("button", { name: "Paste history" }));
  await type(
    "Billing history",
    "Oct 9, 2026 Max plan $106.25 Paid\nSep 9, 2026 Pro plan $21.75 Paid\nAug 9, 2026 €20.00 Paid",
  );
  expect(await screen.findByText(/^2 payments found, \$128\.00 in total/u)).toBeVisible();
  const found = within(await screen.findByRole("list", { name: "Payments found" }));
  expect(found.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Oct 9, 2026$106.25",
    "Sep 9, 2026$21.75",
  ]);
  await press("Add 2 payments");
  await closed();
  expect(add).toHaveBeenCalledWith(expect.objectContaining({ service: "claude", source: "pasted" }));
  expect(region("Payments").getByText("$21.75")).toBeVisible();
});

it("refuses a payment in the future and takes a refund with a minus", async () => {
  await openBilling();
  fireEvent.click(region("Payments").getByRole("button", { name: "Add payment" }));
  fireEvent.change((await dialog()).getByLabelText("Service"), { target: { value: "gemini-api" } });
  await type("Amount in USD", "-31");
  await type("Date", "2999-01-01");
  await press("Save");
  expect(await screen.findByText("Enter a date that is not in the future.")).toBeVisible();
  await type("Date", "2026-01-05");
  await press("Save");
  await closed();
  expect(row("Payments", "-$31.00").getByText("Gemini API")).toBeVisible();
});

it("deletes a payment only after the owner agrees, and says when it fails", async () => {
  await openBilling();
  vi.spyOn(mock.api.billing, "removePayment").mockRejectedValueOnce(new Error("disk"));
  const remove = () => fireEvent.click(row("Payments", "$99.14").getByRole("button", { name: /^Delete/u }));
  remove();
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull());
  expect(region("Payments").getByText("$99.14")).toBeVisible();
  remove();
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(region("Payments").queryByText("$99.14")).toBeNull());
});

it.each([
  ["payment", "addPayments", "Add payment", () => type("Amount in USD", "20")],
  ["balance", "saveBalance", "Set the Claude API balance", () => type("Credit left in USD", "20")],
  ["plan", "savePlan", "Edit the Claude plan", () => type("Price in USD", "20")],
] as const)("keeps the %s dialog open with its text when the save fails", async (_name, method, button, fill) => {
  await openBilling();
  vi.spyOn(mock.api.billing, method).mockRejectedValue(new Error("disk"));
  const [trigger] = screen.getAllByRole("button", { name: button });
  if (!trigger) throw new Error("The button is missing.");
  fireEvent.click(trigger);
  await fill();
  await press("Save");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect((await dialog()).getByDisplayValue("20")).toBeVisible();
});

it.each([
  ["amount", "The amount could not be read."],
  ["currency", "The amount is not in USD."],
  ["service", "The service is not known."],
  ["sender", "The sender could not be checked."],
] as const)("says why a mail has a problem with the %s", async (problem, words) => {
  await openWith((overview) => ({ ...overview, receipts: { ...overview.receipts, unread: [{ ...MAIL, problem }] } }));
  const mail = row("Mails to check", "Your receipt");
  expect(mail.getByText(words)).toBeVisible();
  expect(mail.getByText("From billing@example.com, in owner@example.com")).toBeVisible();
});

it("adds the payment of a mail with the data that was read", async () => {
  await openWith((overview) => ({ ...overview, receipts: { ...overview.receipts, unread: [MAIL] } }));
  const add = vi.spyOn(mock.api.billing, "addPayments");
  fireEvent.click(row("Mails to check", "Your receipt").getByRole("button", { name: /^Add the payment/u }));
  const form = await dialog();
  expect(form.getByLabelText("Service")).toHaveValue("openai-api");
  expect(form.getByLabelText("Date")).toHaveValue("2026-10-04");
  expect(form.getByLabelText("Amount in USD")).toHaveValue("12.5");
  await press("Save");
  await closed();
  expect(add).toHaveBeenCalledExactlyOnceWith({
    service: "openai-api",
    source: "typed",
    payments: [{ date: "2026-10-04", amountUsd: 12.5, note: "" }],
    mailId: "mail-1",
  });
});

it("ignores a mail that is not a payment, and says when that fails", async () => {
  await openBilling();
  vi.spyOn(mock.api.billing, "ignoreMail").mockRejectedValueOnce(new Error("disk"));
  const ignore = () => fireEvent.click(region("Mails to check").getByRole("button", { name: /is not a payment$/u }));
  ignore();
  expect(await region("Mails to check").findByRole("alert")).toBeVisible();
  ignore();
  await waitFor(() => expect(screen.queryByRole("region", { name: "Mails to check" })).toBeNull());
});

it("offers the Gmail fix when Gmail refused the sign-in", async () => {
  await openWith((overview) => ({ ...overview, receipts: { ...overview.receipts, state: "refused" } }));
  const connections = region("Connections");
  expect(connections.getByText("owner@example.com")).toBeVisible();
  expect(connections.getAllByText(/^Last read on /u)).toHaveLength(2);
  fireEvent.click(connections.getByRole("button", { name: "Fix Gmail" }));
  expect(opened.app).toHaveBeenCalledWith("gmail");
  expect(region("What you pay").getByRole("button", { name: "Fix Gmail" })).toBeVisible();
});

it("lets no bot read billing at first, and turns one on and off", async () => {
  await openBilling();
  const set = vi.spyOn(mock.api.billing, "setAgents").mockRejectedValueOnce(new Error("disk"));
  const list = within(await region("Connections").findByRole("list", { name: "Bots that can read billing" }));
  const [first] = await list.findAllByRole("switch");
  if (!first) throw new Error("The mock has no bot.");
  for (const item of list.getAllByRole("switch")) expect(item).not.toBeChecked();
  fireEvent.click(first);
  expect(await list.findByRole("alert")).toBeVisible();
  expect(first).not.toBeChecked();
  fireEvent.click(first);
  await waitFor(() => expect(first).toBeChecked());
  await waitFor(() => expect(first).toBeEnabled());
  fireEvent.click(first);
  await waitFor(() => expect(first).not.toBeChecked());
  expect(set.mock.calls.map(([input]) => input.agentIds.length)).toEqual([1, 1, 0]);
});

it("reads billing only while the billing view shows", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  await openBilling();
  const read = vi.spyOn(mock.api.billing, "overview").mockClear();
  const pass = () => vi.advanceTimersByTimeAsync(BILLING_REFRESH_MS);
  await pass();
  expect(read).toHaveBeenCalledTimes(1);
  setCovered(true);
  flush();
  await pass();
  expect(read).toHaveBeenCalledTimes(1);
  setCovered(false);
  flush();
  await waitFor(() => expect(read.mock.calls.filter(([input]) => input.refresh)).toHaveLength(2));
  fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Limits" })).toHaveAttribute("aria-selected", "true"));
  read.mockClear();
  await pass();
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "Billing" }));
  await waitFor(() => expect(read).toHaveBeenCalledWith({ refresh: true }));
  cleanup();
  read.mockClear();
  await pass();
  expect(read).not.toHaveBeenCalled();
});

it("says that payments can be missing when Gmail shows only the Inbox", async () => {
  await openWith((overview) => ({ ...overview, receipts: { ...overview.receipts, inboxOnly: true } }));
  expect(region("What you pay").getByText(/^Gmail shows only the Inbox/u)).toBeTruthy();
  expect(region("Connections").getByText(/^Gmail shows only the Inbox/u)).toBeTruthy();
});

it("says that payments can be missing when Gmail did not give a mail", async () => {
  await openWith((overview) => ({ ...overview, receipts: { ...overview.receipts, missed: true } }));
  expect(region("What you pay").getByText(/^Gmail did not give some mails/u)).toBeTruthy();
  expect(region("Connections").getByText(/^Gmail did not give some mails/u)).toBeTruthy();
});

it("shows what was paid when the tax of a purchase is not known", async () => {
  await openWith((overview) => ({
    ...overview,
    credits: overview.credits.map((credit) => ({ ...credit, boughtUsd: null, paidUsd: 15, usedUsd: null })),
  }));
  expect(region("API credits").getAllByText("Paid $15.00, tax not known · Used: not known")).toHaveLength(3);
});

it("opens on Billing when a bot's card asks for it, and stays free to change after that", async () => {
  const [requested, setRequested] = createSignal(true);
  const shown = vi.fn(() => setRequested(false));
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel
            serverId="local"
            hostName="This Mac"
            onBack={vi.fn()}
            billingRequested={requested()}
            onBillingShown={shown}
            port={{ billing: mock.api.billing, agent: mock.api.agent, openUrl: opened.url }}
          />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
  await screen.findByRole("region", { name: "Payments" });
  expect(shown).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Payments" })).toBeNull());
});

it.each([
  ["needs-update", /^Marion Life needs an update/u, "Open Marion Life"],
  ["refused", /^Marion Life refused the key/u, "Fix Marion Life"],
  ["ready", /^Marion Life has no AI payments yet/u, "Open Marion Life"],
] as const)("says what to do when Marion Life is %s and nothing is known", async (state, note, button) => {
  await openWith((overview) => ({ ...EMPTY(overview), life: { state, readAt: null, found: 0 } }));
  expect(region("What you pay").getByText(note)).toBeTruthy();
  fireEvent.click(region("What you pay").getByRole("button", { name: button }));
  if (state === "refused") expect(opened.life).toHaveBeenCalledOnce();
  else expect(opened.url).toHaveBeenCalledWith("https://marionberry.app");
});

it("edits and deletes a Marion Life payment, and says that Marion Life does not change", async () => {
  await openBilling();
  const life = row("Payments", "Google AI");
  expect(life.getByText("Marion Life")).toBeTruthy();
  expect(region("Connections").getByText(/^1 AI entry\./u)).toBeTruthy();
  expect(region("API credits").getByText("$4.10 of API use this month on this Mac, at API prices")).toBeTruthy();
  fireEvent.click(life.getByRole("button", { name: /^Delete/u }));
  expect(await screen.findByText(/Marion Life does not change\.$/u)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull());
  fireEvent.click(life.getByRole("button", { name: /^Edit/u }));
  expect((await dialog()).getByText(/^This changes only this payment/u)).toBeVisible();
  await type("Amount in USD", "7.77");
  await press("Save");
  await closed();
  expect(row("Payments", "$7.77").getByText("Entered by you")).toBeVisible();
});

it("shows the history and the sums of one account", async () => {
  await openBilling();
  fireEvent.click(region("Payments").getByRole("tab", { name: "Claude" }));
  const sum = await region("Payments").findByRole("status");
  expect(sum.textContent).toMatch(/^Claude: .* this month, .* this year, \$145\.39 in total since /u);
  expect(region("Payments").getAllByRole("listitem")).toHaveLength(3);
  expect(region("Payments").queryByText("OpenAI API")).toBeNull();
  fireEvent.click(region("Payments").getByRole("tab", { name: "All" }));
  await waitFor(() => expect(region("Payments").getAllByRole("listitem")).toHaveLength(6));
});

it("opens the history of the account that the chat command asks for", async () => {
  const scrolled = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const [requested, setRequested] = createSignal<"chatgpt" | false>("chatgpt");
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel
            serverId="local"
            hostName="This Mac"
            onBack={vi.fn()}
            billingRequested={requested()}
            onBillingShown={() => setRequested(false)}
            port={{ billing: mock.api.billing, agent: mock.api.agent, openUrl: opened.url }}
          />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
  const payments = await screen.findByRole("region", { name: "Payments" });
  expect(within(payments).getByRole("tab", { name: "ChatGPT" })).toHaveAttribute("aria-selected", "true");
  await waitFor(() => expect(scrolled.mock.contexts).toContain(payments));
  scrolled.mockRestore();
});

it("offers to add a payment that Marion Life does not know, with the facts filled in", async () => {
  const warnings: BillingWarning[] = [
    { kind: "price-check", provider: "chatgpt", plan: "Pro 5x", priceUsd: 20, date: "2026-12-16" },
    { kind: "not-counted", provider: "google", name: "Gemini Pro", amountUsd: 5 },
  ];
  await openWith((overview) => ({ ...overview, warnings }));
  expect(region("Warnings").getByText(/ChatGPT is on Pro 5x.*Marion Life has \$20\.00 a month/u)).toBeVisible();
  expect(region("Warnings").getByText(/Gemini Pro \(\$5\.00\) is not in the totals/u)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Add the ChatGPT Pro 5x payment" }));
  expect((await dialog()).getByLabelText("Service")).toHaveValue("chatgpt");
  expect((await dialog()).getByLabelText("Date")).toHaveValue("2026-12-16");
  expect((await dialog()).getByLabelText("Amount in USD")).toHaveValue("");
  await press("Cancel");
  await closed();
  fireEvent.click(screen.getByRole("button", { name: "Add the Gemini Pro payment" }));
  expect((await dialog()).getByLabelText("Service")).toHaveValue("google");
  expect((await dialog()).getByLabelText("Date")).toHaveValue("");
  expect((await dialog()).getByLabelText("Amount in USD")).toHaveValue("5");
});
