import {
  BearerConnectionTarget,
  SshConnectionTarget,
} from "@marion-code/client-runtime/connection";
import { EnvironmentId } from "@marion-code/contracts";
import * as Option from "effect/Option";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const update = vi.hoisted(() => vi.fn());
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: (() => update) as never,
}));

import { render } from "../../../test/render";
import { MacStepsPicker, offersMacSteps } from "./MacStepsPicker";

const environmentId = EnvironmentId.make("laptop");

it("saves the choice on that computer and warns about doing without", async () => {
  await using screen = await render(<MacStepsPicker environmentId={environmentId} value="ask" />);
  await expect.element(screen.getByText("Steps that need this Mac")).toBeVisible();
  await screen.getByRole("combobox").click();
  await page.getByRole("option", { name: "Do without" }).click();
  expect(update.mock.calls).toEqual([[{ macSteps: "without" }]]);
  const warning = screen.getByText("Work that needs a Mac stays undone", { exact: false });
  await expect.element(warning).not.toBeInTheDocument();
  await screen.rerender(<MacStepsPicker environmentId={environmentId} value="without" />);
  await expect.element(warning).toBeVisible();
});

it("is there only for a computer reached through SSH that is not a Mac", () => {
  const common = { environmentId, label: "Laptop", connectionId: "one" };
  const ssh = new SshConnectionTarget(common);
  const offers = (target: SshConnectionTarget | BearerConnectionTarget, os: string | null) =>
    offersMacSteps({
      entry: { target, profile: Option.none(), enabled: true },
      serverConfig: os === null ? null : { environment: { platform: { os } } },
    } as never);
  expect(offers(ssh, "linux")).toBe(true);
  expect(offers(ssh, "darwin")).toBe(false);
  expect(offers(ssh, null)).toBe(false);
  expect(offers(new BearerConnectionTarget(common), "linux")).toBe(false);
});
