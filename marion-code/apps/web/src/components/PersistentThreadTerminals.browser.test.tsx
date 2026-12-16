import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@marion-code/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { DEFAULT_THREAD_TERMINAL_HEIGHT } from "~/types";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

vi.mock("~/components/ThreadTerminalDrawer", () => new Promise(() => {}));

it("keeps the space of an open terminal while its code loads", async () => {
  const plain = threadWithHistory("thread-plain", 1);
  const withTerminal = threadWithHistory("thread-terminal", 1);
  using _environment = installFakeEnvironment([plain, withTerminal]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  useTerminalUiStateStore
    .getState()
    .setTerminalOpen(scopeThreadRef(ENVIRONMENT_ID, withTerminal.id), true);
  const path = (id: string) => `/${ENVIRONMENT_ID}/${id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path(plain.id)] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-plain.")).toBeVisible();
  expect(document.querySelector("[data-terminal-drawer-space]")).toBeNull();

  await router.navigate({ href: path(withTerminal.id) });
  await expect.element(page.getByText("Answer 0 for thread-terminal.")).toBeVisible();
  const space = document.querySelector<HTMLElement>("[data-terminal-drawer-space]");
  expect(space?.getBoundingClientRect().height).toBe(DEFAULT_THREAD_TERMINAL_HEIGHT);
});
