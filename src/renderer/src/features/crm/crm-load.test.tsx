import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { crmDemoSeed } from "../../../stories/crm-fixtures";
import { createMockMarion } from "../../../stories/mock-marion";
import { CrmScreen } from "./CrmScreen";
import { desktopCrmHost } from "./crm-port";

let mock: ReturnType<typeof createMockMarion>;

beforeEach(() => {
  mock = createMockMarion({ crm: crmDemoSeed() });
  vi.stubGlobal("marion", mock.api);
  vi.stubGlobal("matchMedia", (query: string) => Object.assign(new EventTarget(), { matches: false, media: query }));
});

afterEach(() => {
  cleanup();
  mock.dispose();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = () => render(() => <CrmScreen serverId="local" host={desktopCrmHost("local")} agents={[]} />);
const tryAgain = () => screen.findByRole("button", { name: "Try again" });

async function firstCustomer(): Promise<string> {
  const { customers } = await mock.api.crm.customers({}, "local");
  const [first] = [...customers].sort((a, b) => a.name.localeCompare(b.name));
  if (!first) throw new Error("The seed has no customer.");
  return first.name;
}

it("says that the customers did not load, and loads them with Try again", async () => {
  const name = await firstCustomer();
  vi.spyOn(mock.api.crm, "overview").mockRejectedValueOnce(new Error("offline"));
  open();
  const retry = await tryAgain();
  expect(screen.queryByText("No customers yet")).toBeNull();
  fireEvent.click(retry);
  expect((await screen.findAllByText(name)).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("loads the paid payments again after a failed read", async () => {
  const { payments } = await mock.api.crm.payments({ state: "paid" }, "local");
  const [first] = payments;
  if (!first) throw new Error("The seed has no paid payment.");
  open();
  await screen.findAllByText(await firstCustomer());
  const read = mock.api.crm.payments;
  let failures = 1;
  vi.spyOn(mock.api.crm, "payments").mockImplementation(async (input, serverId) => {
    if (input.state === "paid" && failures > 0) {
      failures -= 1;
      throw new Error("offline");
    }
    return read(input, serverId);
  });
  fireEvent.click(screen.getByRole("tab", { name: /^Payments/u }));
  fireEvent.click(await screen.findByRole("button", { name: /^History/u }));
  const retry = await tryAgain();
  expect(screen.queryByText("No payments match")).toBeNull();
  fireEvent.click(retry);
  expect((await screen.findAllByText(first.label)).length).toBeGreaterThan(0);
});

it("offers Try again when the activity of a customer did not load", async () => {
  const name = await firstCustomer();
  vi.spyOn(mock.api.crm, "activity").mockRejectedValueOnce(new Error("offline"));
  open();
  fireEvent.click(await screen.findByRole("button", { name }));
  fireEvent.click(await tryAgain());
  await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
});

it("says that an amount is not valid when you leave the field", async () => {
  open();
  fireEvent.click(await screen.findByRole("button", { name: await firstCustomer() }));
  fireEvent.click(await screen.findByRole("button", { name: "Add payment" }));
  const amount = await screen.findByLabelText(/^Amount/u);
  fireEvent.input(amount, { target: { value: "1,20,0" } });
  fireEvent.blur(amount);
  expect(await screen.findByText("Enter a valid amount, for example 1200.")).toBeVisible();
  fireEvent.focus(amount);
  fireEvent.input(amount, { target: { value: "1,200" } });
  fireEvent.blur(amount);
  await waitFor(() => expect(screen.queryByText("Enter a valid amount, for example 1200.")).toBeNull());
});
