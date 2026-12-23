import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@marion-code/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => mocks.refresh) as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => true) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => vi.fn()) as never,
}));

import { act, render } from "../../../test/render";
import { ProviderStatusBanner } from "./ProviderStatusBanner";

const signedOut: ServerProvider = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: "2.1.356",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-12-22T00:00:00Z",
  models: [],
  skills: [],
  slashCommands: [],
  setup: { canAuthenticate: true, canInstall: true },
};
const banner = (status: ServerProvider) => (
  <ProviderStatusBanner
    environmentId={EnvironmentId.make("laptop")}
    status={status}
    onDismiss={() => {}}
  />
);

beforeEach(() => {
  vi.useFakeTimers();
  mocks.refresh.mockReset().mockResolvedValue({ _tag: "Success" });
});
afterEach(() => void vi.useRealTimers());

it("checks a signed-out provider again until it is signed in", async () => {
  const screen = await render(banner(signedOut));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(mocks.refresh).toHaveBeenCalledOnce();
  await screen.rerender(banner({ ...signedOut, checkedAt: "2026-12-22T00:00:01Z" }));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(mocks.refresh).toHaveBeenCalledOnce();
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(mocks.refresh).toHaveBeenCalledTimes(3);
  await screen.rerender(
    banner({ ...signedOut, status: "ready", auth: { status: "authenticated" } }),
  );
  await act(() => vi.advanceTimersByTimeAsync(90_000));
  expect(mocks.refresh).toHaveBeenCalledTimes(3);
});
