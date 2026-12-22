import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StoryAppProviders } from "../../../stories/conversation-story-support";
import { createMockMarion } from "../../../stories/mock-marion";
import { AgentsProvider } from "../agents/agents-context";
import { PresenceProvider } from "../team/team-context";
import { AgentUsagePanel } from "./AgentUsagePanel";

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
  vi.unstubAllGlobals();
});

async function openBilling() {
  render(() => (
    <StoryAppProviders>
      <PresenceProvider>
        <AgentsProvider>
          <AgentUsagePanel
            serverId="local"
            hostName="This Mac"
            onBack={vi.fn()}
            port={{ billing: mock.api.billing, agent: mock.api.agent }}
          />
        </AgentsProvider>
      </PresenceProvider>
    </StoryAppProviders>
  ));
  fireEvent.click(await screen.findByRole("tab", { name: "Billing" }));
  return within(await screen.findByRole("region", { name: "Payments" }));
}

async function field(name: string): Promise<HTMLInputElement> {
  return within(await screen.findByRole("dialog")).getByLabelText<HTMLInputElement>(name);
}

async function type(name: string, value: string) {
  fireEvent.input(await field(name), { target: { value } });
}

async function press(name: string) {
  fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name }));
}

it("shows the plans with their dates, and says when a plan ends", async () => {
  await openBilling();
  const plans = screen.getByRole("region", { name: "Plans" });
  expect(within(plans).getByText(/^Renews /u)).toBeVisible();
  expect(within(plans).getByText(/^Ends .* It does not renew\.$/u)).toBeVisible();
  expect(within(plans).getByText("From ChatGPT")).toBeVisible();
  expect(within(plans).getByText("Estimated")).toBeVisible();
});

it("confirms an estimate with the amount that the owner types, after it refuses a wrong one", async () => {
  const payments = await openBilling();
  fireEvent.click(payments.getByRole("button", { name: /^Confirm the ChatGPT payment/u }));
  await type("Amount in USD", "abc");
  await press("Save");
  expect(await screen.findByText("Enter an amount in USD.")).toBeVisible();
  await type("Amount in USD", "$108.88");
  await press("Save");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(payments.getByText("$108.88")).toBeVisible();
  expect(payments.queryByRole("button", { name: /^Confirm the ChatGPT payment/u })).toBeNull();
});

it("adds each paid line of a pasted history and skips the rest", async () => {
  const payments = await openBilling();
  fireEvent.click(payments.getByRole("button", { name: "Paste history" }));
  await type(
    "Billing history",
    "Oct 9, 2026 Max plan $106.25 Paid\nSep 9, 2026 Pro plan $21.25 Paid\nAug 9, 2026 €20.00 Paid",
  );
  expect(await screen.findByText(/^2 payments found, \$127\.50 in total/u)).toBeVisible();
  const found = within(await screen.findByRole("list", { name: "Payments found" }));
  expect(found.getAllByRole("listitem").map((row) => row.textContent)).toEqual([
    "Oct 9, 2026$106.25",
    "Sep 9, 2026$21.25",
  ]);
  await press("Add 2 payments");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(payments.getByText("$21.25")).toBeVisible();
});

it("refuses a payment in the future and takes a refund with a minus", async () => {
  const payments = await openBilling();
  fireEvent.click(payments.getByRole("button", { name: "Add payment" }));
  await type("Amount in USD", "-20");
  await type("Date", "2999-01-01");
  await press("Save");
  expect(await screen.findByText("Enter a date that is not in the future.")).toBeVisible();
  await type("Date", "2026-01-05");
  await press("Save");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(payments.getByText("-$20.00")).toBeVisible();
});

it("deletes a payment only after the owner agrees", async () => {
  const payments = await openBilling();
  fireEvent.click(payments.getByRole("button", { name: /^Delete the Claude payment/u }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull());
  expect(payments.getByText("$106.25")).toBeVisible();
  fireEvent.click(await payments.findByRole("button", { name: /^Delete the Claude payment/u }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  await waitFor(() => expect(payments.queryByText("$106.25")).toBeNull());
});

it("keeps the dialog open with the text when a save fails", async () => {
  const payments = await openBilling();
  vi.spyOn(mock.api.billing, "addPayments").mockRejectedValue(new Error("disk"));
  fireEvent.click(payments.getByRole("button", { name: "Add payment" }));
  await type("Amount in USD", "20");
  await press("Save");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(await field("Amount in USD")).toHaveValue("20");
});
