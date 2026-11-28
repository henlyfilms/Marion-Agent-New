import {
  type BrowserProfileSummary,
  type BrowserProxyComputer,
  type BrowserProxySummary,
  nextBrowserProfileHue,
  parseBrowserProxyAddress,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { createStore } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import type { ServerBrowserProfilesOptions } from "../src/features/browser/ServerBrowserProfilesPanel";
import { ServerSettingsModal } from "../src/features/servers/ServerSettingsModal";
import { STORY_HOSTED_SITES } from "../src/preview/fixtures";
import { ServerSettingsStory, serverSettingsArgs } from "./server-settings-story";

const meta = {
  title: "Settings/ServerSettingsModal",
  component: ServerSettingsModal,
  render: (args) => <ServerSettingsStory settings={args} />,
  args: serverSettingsArgs(),
  parameters: {
    layout: "fullscreen",
    a11y: { test: "error" },
    viewport: {
      options: {
        serverDesktop: {
          name: "Server settings — 1200 × 820",
          styles: { width: "1200px", height: "820px" },
        },
        serverMinimum: {
          name: "Server settings — 960 × 640",
          styles: { width: "960px", height: "640px" },
        },
        serverMobile: {
          name: "Server settings — 640 × 720",
          styles: { width: "640px", height: "720px" },
        },
        serverNarrow: {
          name: "Server settings — 480 × 720",
          styles: { width: "480px", height: "720px" },
        },
      },
    },
  },
} satisfies Meta<typeof ServerSettingsModal>;

export default meta;
type Story = StoryObj<typeof meta>;

export const LocalOnline: Story = {};

export const ActionError: Story = {
  args: {
    loadError: "The server did not respond. Check the connection and try again.",
  },
};

export const Sites: Story = {
  args: {
    initialSection: "sites",
    hostedSites: {
      api: {
        list: async () => ({ sites: STORY_HOSTED_SITES.map((site) => ({ ...site })), limit: 3, used: 2 }),
        delete: fn(async () => undefined),
      },
      onOpenSite: fn(),
    },
  },
};

const STORY_BROWSER_PROFILES: BrowserProfileSummary[] = [
  { id: "0a1b2c3d4e5f60718293a4b5c6d7e8f9", name: "Client A", hue: 215, agentIds: ["chief", "research"], tabCount: 3 },
  { id: "f9e8d7c6b5a4938271605f4e3d2c1b0a", name: "Client B", hue: 30, agentIds: ["sales"], tabCount: 1 },
  { id: "1b2c3d4e5f60718293a4b5c6d7e8f90a", name: "Personal", hue: 150, agentIds: [], tabCount: 0 },
];

const STORY_BROWSER_PROXIES: BrowserProxySummary[] = [
  {
    id: "5c6d7e8f90a1b2c3d4e5f60718293a4b",
    scheme: "socks5",
    host: "home.example.net",
    port: 1080,
    username: "agent",
    hasPassword: true,
    profileIds: ["0a1b2c3d4e5f60718293a4b5c6d7e8f9"],
    failure: null,
  },
];

const STORY_BROWSER_COMPUTERS: BrowserProxyComputer[] = [
  {
    id: "7e8f90a1b2c3d4e5f60718293a4b5c6d",
    memberId: "member-ada",
    name: "Ada Lovelace",
    online: true,
    mine: false,
    profileIds: ["f9e8d7c6b5a4938271605f4e3d2c1b0a"],
    failure: null,
  },
];

interface StoryComputers {
  computers: readonly BrowserProxyComputer[];
  sharing: boolean;
}

function storyBrowserProfiles(
  initial: readonly BrowserProfileSummary[],
  initialProxies: readonly BrowserProxySummary[] = [],
  initialComputers?: StoryComputers,
): ServerBrowserProfilesOptions {
  const [state, setState] = createStore<{
    profiles: BrowserProfileSummary[] | undefined;
    sharedAgentIds: string[] | undefined;
    proxies: BrowserProxySummary[] | undefined;
    computers: BrowserProxyComputer[] | undefined;
    sharing: boolean | undefined;
  }>({
    profiles: initial.map((profile) => ({ ...profile, agentIds: [...profile.agentIds] })),
    proxies: initialProxies.map((proxy) => ({ ...proxy, profileIds: [...proxy.profileIds] })),
    computers: (initialComputers?.computers ?? []).map((computer) => ({
      ...computer,
      profileIds: [...computer.profileIds],
    })),
    sharing: initialComputers?.sharing,
    sharedAgentIds: ["chief", "research", "sales", "writer", "support"].filter(
      (agentId) => !initial.some((profile) => profile.agentIds.includes(agentId)),
    ),
  });
  const change = (recipe: (profiles: BrowserProfileSummary[]) => void) => async () =>
    setState((draft) => {
      if (draft.profiles) recipe(draft.profiles);
    });
  return {
    listAgents: async () => [
      { id: "chief", name: "Chief" },
      { id: "research", name: "Research" },
      { id: "sales", name: "Sales Outbound" },
    ],
    store: {
      state,
      refresh: async () => undefined,
      follow: () => () => undefined,
      create: async (name) => {
        if (state.profiles?.some((profile) => profile.name.toLowerCase() === name.toLowerCase()))
          throw new Error(sourceText("error.backend.browserProfileNameTaken"));
        const id = crypto.randomUUID().replaceAll("-", "");
        await change((profiles) => {
          profiles.push({
            id,
            name,
            hue: nextBrowserProfileHue(profiles.map((profile) => profile.hue)),
            agentIds: [],
            tabCount: 0,
          });
        })();
        return id;
      },
      rename: (profileId, name) =>
        change((profiles) => {
          const profile = profiles.find((item) => item.id === profileId);
          if (profile) profile.name = name;
        })(),
      recolor: (profileId, hue) =>
        change((profiles) => {
          const profile = profiles.find((item) => item.id === profileId);
          if (profile) profile.hue = hue;
        })(),
      clear: (profileId) =>
        change((profiles) => {
          const profile = profiles.find((item) => item.id === profileId);
          if (profile) profile.tabCount = 0;
        })(),
      remove: async (profileId) =>
        setState((draft) => {
          const index = draft.profiles?.findIndex((item) => item.id === profileId) ?? -1;
          if (index < 0) return;
          draft.sharedAgentIds?.push(...(draft.profiles?.[index]?.agentIds ?? []));
          draft.profiles?.splice(index, 1);
        }),
      saveProxy: async (input) => {
        const parsed = parseBrowserProxyAddress(input.address);
        if (parsed === null) throw new Error(sourceText("error.backend.browserProxyAddressInvalid"));
        const { scheme, host, port, username, password } = parsed;
        const id = input.proxyId ?? crypto.randomUUID().replaceAll("-", "");
        setState((draft) => {
          const proxies = draft.proxies ?? [];
          const existing = proxies.find((proxy) => proxy.id === id);
          const fields = {
            scheme,
            host,
            port,
            username,
            hasPassword: password !== null || (existing?.hasPassword === true && input.keepPassword === true),
          };
          if (existing) Object.assign(existing, fields);
          else proxies.push({ id, ...fields, profileIds: [], failure: null });
          draft.proxies = proxies;
          if (input.assignTo !== undefined) assignStoryProxy(draft, input.assignTo, id);
        });
      },
      removeProxy: async (proxyId) =>
        setState((draft) => {
          draft.proxies = draft.proxies?.filter((proxy) => proxy.id !== proxyId);
          draft.computers = draft.computers?.filter((computer) => computer.id !== proxyId);
        }),
      setProfileProxy: async (profileId, proxyId) => setState((draft) => assignStoryProxy(draft, profileId, proxyId)),
      setSharing: async (sharing, assignTo) =>
        setState((draft) => {
          draft.sharing = sharing;
          const computers = draft.computers ?? [];
          let mine = computers.find((computer) => computer.mine);
          if (sharing && !mine) {
            mine = {
              id: crypto.randomUUID().replaceAll("-", ""),
              memberId: "member-you",
              name: "You",
              online: true,
              mine: true,
              profileIds: [],
              failure: null,
            };
            computers.push(mine);
          }
          if (mine) mine.online = sharing;
          draft.computers = computers;
          if (mine && assignTo !== undefined) assignStoryProxy(draft, assignTo, mine.id);
        }),
    },
  };
}

function assignStoryProxy(
  draft: { proxies: BrowserProxySummary[] | undefined; computers: BrowserProxyComputer[] | undefined },
  profileId: string,
  proxyId: string | null,
): void {
  for (const proxy of [...(draft.proxies ?? []), ...(draft.computers ?? [])]) {
    proxy.profileIds = proxy.profileIds.filter((id) => id !== profileId);
    if (proxy.id === proxyId) proxy.profileIds.push(profileId);
  }
}

export const BrowserProfiles: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory settings={{ ...args, browserProfiles: storyBrowserProfiles(STORY_BROWSER_PROFILES) }} />
  ),
};

export const BrowserProfilesWithProxies: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory
      settings={{ ...args, browserProfiles: storyBrowserProfiles(STORY_BROWSER_PROFILES, STORY_BROWSER_PROXIES) }}
    />
  ),
};

export const BrowserProfilesProxyFailing: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory
      settings={{
        ...args,
        browserProfiles: storyBrowserProfiles(
          STORY_BROWSER_PROFILES,
          STORY_BROWSER_PROXIES.map((proxy): BrowserProxySummary => ({ ...proxy, failure: "unreachable" })),
        ),
      }}
    />
  ),
};

export const BrowserProfilesProxySignInRefused: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory
      settings={{
        ...args,
        browserProfiles: storyBrowserProfiles(
          STORY_BROWSER_PROFILES,
          STORY_BROWSER_PROXIES.map((proxy): BrowserProxySummary => ({ ...proxy, failure: "signIn" })),
        ),
      }}
    />
  ),
};

export const BrowserProfilesWithComputers: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory
      settings={{
        ...args,
        browserProfiles: storyBrowserProfiles(STORY_BROWSER_PROFILES, STORY_BROWSER_PROXIES, {
          computers: STORY_BROWSER_COMPUTERS,
          sharing: false,
        }),
      }}
    />
  ),
};

export const BrowserProfilesComputerOffline: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => (
    <ServerSettingsStory
      settings={{
        ...args,
        browserProfiles: storyBrowserProfiles(STORY_BROWSER_PROFILES, [], {
          computers: STORY_BROWSER_COMPUTERS.map((computer) => ({ ...computer, online: false })),
          sharing: false,
        }),
      }}
    />
  ),
};

export const BrowserProfilesEmpty: Story = {
  args: { initialSection: "browser-profiles" },
  render: (args) => <ServerSettingsStory settings={{ ...args, browserProfiles: storyBrowserProfiles([]) }} />,
};

export const SmallViewport: Story = {
  parameters: {
    viewport: { defaultViewport: "serverMobile" },
  },
};
