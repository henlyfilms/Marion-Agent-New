import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
} from "@marion-code/contracts";
import * as Option from "effect/Option";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const fake = vi.hoisted(() => ({
  auth: null as unknown,
  listeners: new Set<() => void>(),
  start: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  carry: vi.fn(async () => undefined),
  openExternal: vi.fn(async () => undefined),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: (() => "auth") as never,
      startProviderAuth: fake.start as never,
    },
  };
});
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../../state/query"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    fake.listeners.add(listener);
    return () => fake.listeners.delete(listener);
  };
  return {
    ...(await original()),
    useEnvironmentQuery: (() => ({
      data: useSyncExternalStore(subscribe, () => fake.auth),
      error: null,
      isPending: false,
      refresh: vi.fn(),
    })) as never,
  };
});
vi.mock(import("../../localApi"), async (original) => ({
  ...(await original()),
  ensureLocalApi: () => ({ shell: { openExternal: fake.openExternal } }) as never,
}));
vi.mock(import("../../connection/sshBridge"), async (original) => ({
  ...(await original()),
  getSshBridge: () => ({ carrySignInReturn: fake.carry }) as never,
}));

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";

const environmentId = EnvironmentId.make("laptop");
const instanceId = ProviderInstanceId.make("claude");
const target = { alias: "g14", hostname: "g14", username: null, port: null };
const provider: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("claudeAgent"),
  installed: true,
  enabled: true,
  version: "test-version",
  status: "error",
  auth: { status: "unauthenticated" },
  checkedAt: "2026-12-22T00:00:00.000Z",
  models: [],
  skills: [],
  slashCommands: [],
  setup: { canAuthenticate: true, canInstall: true },
};
const authState = (url: string | null): ProviderAuthState => ({
  instanceId,
  phase: url === null ? "idle" : "waiting",
  flowId: url === null ? null : "flow-1",
  authorizationUrl: url,
  expiresAt: null,
  message: null,
});

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  fake.auth = authState(null);
  const get = appAtomRegistry.get.bind(appAtomRegistry);
  vi.spyOn(appAtomRegistry, "get").mockImplementation(((atom: never) =>
    atom === (environmentCatalog.catalogValueAtom as never)
      ? {
          entries: new Map([
            [environmentId, { profile: Option.some({ _tag: "SshConnectionProfile", target }) }],
          ]),
        }
      : get(atom)) as never);
});

async function signIn(url: string) {
  const screen = await render(
    <ProviderAuthenticationSection
      environmentId={environmentId}
      environmentLabel="Laptop"
      instanceId={instanceId}
      provider={provider}
      readOnly={false}
    />,
  );
  const button = (label: string) =>
    [...screen.container.querySelectorAll("button")].find(
      (element) => element.textContent === label,
    );
  await act(async () => button("Sign in")!.click());
  fake.auth = authState(url);
  await act(async () => {
    for (const listener of fake.listeners) listener();
  });
  return Object.assign(screen, { button });
}

const link = (page: string, answer: string) =>
  `${page}?redirect_uri=${encodeURIComponent(answer)}&state=s`;

it.each([
  [link("https://claude.com/cai/oauth/authorize", "http://localhost:44389/callback"), 44_389],
  [link("https://auth.openai.com/oauth/authorize", "http://localhost:1455/auth/callback"), 1455],
])("opens a known sign-in page of another computer by itself", async (url, port) => {
  await using _screen = await signIn(url);
  await vi.waitFor(() => expect(fake.openExternal).toHaveBeenCalledWith(url));
  expect(fake.carry).toHaveBeenCalledExactlyOnceWith(target, port);
  expect(fake.start).toHaveBeenCalledWith({
    environmentId,
    input: { instanceId, callbackMode: "server" },
  });
});

it.each([
  link("https://example.com/oauth/authorize", "http://localhost:44389/callback"),
  link("https://claude.ai/oauth/authorize", "http://localhost:5432/callback"),
  link("https://accounts.google.com/o/oauth2/auth", "http://127.0.0.1:46353/"),
])("only shows the link of another page: %s", async (url) => {
  await using screen = await signIn(url);
  const open = screen.button("Open browser");
  expect(open?.disabled).toBe(false);
  expect(fake.openExternal).not.toHaveBeenCalled();
  await act(async () => open!.click());
  await vi.waitFor(() => expect(fake.openExternal).toHaveBeenCalledWith(url));
  expect(fake.carry).not.toHaveBeenCalled();
});
