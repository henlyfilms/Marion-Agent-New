import { AGENT_PROVIDERS, type AgentProviderId, agentProviderDescriptor } from "@marion/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@marion/i18n";
import {
  AppWindow,
  ArrowLeftRight,
  Bot,
  Brain,
  CalendarClock,
  Download,
  FlaskConical,
  HardDrive,
  KeyRound,
  Settings,
  Smile,
  Sparkles,
} from "@marion/ui";
import type { ServerSettingsSection } from "../servers/ServerSettingsModal";
import { navItem, navItems, type SettingsTab } from "./settings-tabs";

export const SERVER_SECTION_TEXT = {
  general: { title: "server.settings.generalTitle", description: "server.settings.generalDescription" },
  personality: { title: "server.settings.personalityTitle", description: "server.settings.personalityDescription" },
  agents: { title: "server.settings.agentDefaultsTitle", description: "server.settings.agentsDescription" },
  memory: { title: "server.settings.memoryTitle", description: "server.settings.memoryDescription" },
  vault: { title: "server.settings.vaultTitle", description: "server.settings.vaultDescription" },
  storage: { title: "server.settings.storageTitle", description: "server.settings.storageDescription" },
  providers: { title: "server.settings.providersTitle", description: "server.settings.providersDescription" },
  import: { title: "server.settings.importTitle", description: "server.settings.importDescription" },
  transfer: { title: "server.settings.transferTitle", description: "server.settings.transferDescription" },
  routines: { title: "server.settings.routinesTitle", description: "server.settings.routinesDescription" },
  "browser-profiles": { title: "browser.profiles.title", description: "browser.profiles.subtitle" },
  experimental: {
    title: "server.settings.experimentalTitle",
    description: "server.settings.experimentalDescription",
  },
} as const satisfies Record<ServerSettingsSection, { title: AppTextKey; description: AppTextKey }>;

export const SERVER_NAV_SECTIONS: ReadonlyArray<{
  value: ServerSettingsSection;
  icon: typeof Settings;
  group?: AppTextKey;
}> = [
  { value: "general", icon: Settings },
  { value: "providers", icon: Sparkles },
  { value: "personality", icon: Smile },
  { value: "agents", icon: Bot, group: "server.settings.group.agents" },
  { value: "memory", icon: Brain, group: "server.settings.group.agents" },
  { value: "vault", icon: KeyRound, group: "server.settings.group.agents" },
  { value: "browser-profiles", icon: AppWindow, group: "server.settings.group.agents" },
  { value: "routines", icon: CalendarClock, group: "server.settings.group.agents" },
  { value: "storage", icon: HardDrive, group: "server.settings.group.server" },
  { value: "import", icon: Download, group: "server.settings.group.server" },
  { value: "transfer", icon: ArrowLeftRight, group: "server.settings.group.server" },
  { value: "experimental", icon: FlaskConical, group: "server.settings.group.server" },
];

function serverSectionIcon(section: ServerSettingsSection): typeof Settings {
  return SERVER_NAV_SECTIONS.find((item) => item.value === section)?.icon ?? Settings;
}

type SettingsSearchTarget =
  | { kind: "app"; tab: SettingsTab; anchor?: AppTextKey | undefined }
  | {
      kind: "server";
      section: ServerSettingsSection;
      anchor?: AppTextKey | undefined;
      provider?: AgentProviderId | undefined;
    }
  | { kind: "bot" };

type SettingsSearchTitle = { key: AppTextKey } | { provider: AgentProviderId };

export interface SettingsSearchEntry {
  id: string;
  target: SettingsSearchTarget;
  title: SettingsSearchTitle;
  descriptionKey?: AppTextKey | undefined;
  keywordKeys?: readonly AppTextKey[] | undefined;
  macOS?: boolean | undefined;
}

const KEYWORDS = {
  compaction: "settings.search.keywords.compaction",
  usageLimit: "settings.search.keywords.usageLimit",
  theme: "settings.search.keywords.theme",
  role: "settings.search.keywords.role",
  skills: "settings.search.keywords.skills",
  phone: "settings.search.keywords.phone",
  learning: "settings.search.keywords.learning",
  provider: "settings.search.keywords.provider",
  model: "settings.search.keywords.model",
} as const satisfies Record<string, AppTextKey>;

const APP_KEYWORDS: Partial<Record<AppTextKey, readonly AppTextKey[]>> = {
  "settings.appearance.theme.title": [KEYWORDS.theme],
  "settings.models.quotaFallback.title": [KEYWORDS.usageLimit],
  "settings.models.defaultProvider.title": [KEYWORDS.provider, KEYWORDS.model],
  "settings.team.skills.title": [KEYWORDS.skills],
  "settings.connections.phoneAccess.title": [KEYWORDS.phone],
  "settings.tab.phone.title": [KEYWORDS.phone],
  "settings.learning.enabled.title": [KEYWORDS.learning],
  "settings.learning.learnEveryTurn.title": [KEYWORDS.learning],
};

const APP_ENTRIES: ReadonlyArray<SettingsSearchEntry> = navItems.flatMap((item) => [
  {
    id: `app:${item.value}`,
    target: { kind: "app", tab: item.value },
    title: { key: item.titleKey },
    descriptionKey: item.descriptionKey,
    keywordKeys: APP_KEYWORDS[item.titleKey],
  },
  ...item.rows.map(
    (row): SettingsSearchEntry => ({
      id: `app:${item.value}:${row.titleKey}`,
      target: { kind: "app", tab: item.value, anchor: row.titleKey },
      title: { key: row.titleKey },
      descriptionKey: row.descriptionKey,
      keywordKeys: APP_KEYWORDS[row.titleKey],
      macOS: row.macOS,
    }),
  ),
]);

const SERVER_SECTION_ROWS: Partial<
  Record<ServerSettingsSection, ReadonlyArray<{ key: AppTextKey; anchored?: boolean; keywords?: AppTextKey[] }>>
> = {
  general: [
    { key: "server.settings.name" },
    { key: "server.settings.logo" },
    { key: "server.settings.remoteChatContent" },
    { key: "server.settings.hostKeyTitle" },
    { key: "server.settings.hostKeyRotate" },
  ],
  agents: [
    { key: "server.settings.timezone" },
    { key: "server.settings.turnLimit" },
    { key: "server.settings.agentTaskLimit" },
    { key: "server.settings.mediaApprovalAgents" },
    { key: "agentSettings.automation.title", anchored: true },
    { key: "agentSettings.agentNewChat.title", anchored: true },
    { key: "agentSettings.quickAcknowledgement.title", anchored: true },
    { key: "settings.busyMessage.title", anchored: true },
    { key: "settings.commitCoAuthor.sectionTitle" },
  ],
  memory: [
    { key: "server.settings.memoryLimit" },
    { key: "server.settings.memoryReview", keywords: [KEYWORDS.learning] },
    { key: "server.settings.skillLearning", keywords: [KEYWORDS.learning, KEYWORDS.skills] },
    { key: "server.settings.browsingMemory" },
  ],
  providers: [
    { key: "provider.settings.accounts" },
    { key: "provider.account.add" },
    { key: "provider.settings.showOpenCode", anchored: true },
  ],
  storage: [{ key: "settings.backgroundProcesses.title", anchored: true }],
  experimental: [{ key: "server.settings.experimentalCrm" }],
};

const SERVER_SECTIONS_SEARCHED: readonly ServerSettingsSection[] = [
  "general",
  "providers",
  "personality",
  "agents",
  "memory",
  "vault",
  "browser-profiles",
  "routines",
  "storage",
  "import",
  "transfer",
  "experimental",
];

const SERVER_ENTRIES: ReadonlyArray<SettingsSearchEntry> = SERVER_SECTIONS_SEARCHED.flatMap((section) => [
  {
    id: `server:${section}`,
    target: { kind: "server", section },
    title: { key: SERVER_SECTION_TEXT[section].title },
    descriptionKey: SERVER_SECTION_TEXT[section].description,
    keywordKeys: section === "providers" ? [KEYWORDS.provider] : undefined,
  },
  ...(SERVER_SECTION_ROWS[section] ?? []).map(
    (row): SettingsSearchEntry => ({
      id: `server:${section}:${row.key}`,
      target: { kind: "server", section, anchor: row.anchored ? row.key : undefined },
      title: { key: row.key },
      keywordKeys: row.keywords,
    }),
  ),
]);

const PROVIDER_ROWS: ReadonlyArray<{
  provider: AgentProviderId;
  key: AppTextKey;
  descriptionKey: AppTextKey;
  keywords?: AppTextKey[];
}> = [
  {
    provider: "claude",
    key: "provider.settings.promptCache",
    descriptionKey: "provider.settings.promptCacheDescription",
  },
  {
    provider: "claude",
    key: "provider.settings.cacheExpiryCompaction",
    descriptionKey: "provider.settings.cacheExpiryCompactionDescription",
    keywords: [KEYWORDS.compaction],
  },
  {
    provider: "claude",
    key: "provider.settings.compactWindow",
    descriptionKey: "provider.settings.compactWindowDescription",
    keywords: [KEYWORDS.compaction],
  },
  {
    provider: "claude",
    key: "provider.settings.claudeUserSetup",
    descriptionKey: "provider.settings.claudeUserSetupDescription",
    keywords: [KEYWORDS.skills],
  },
  {
    provider: "antigravity",
    key: "provider.settings.geminiReserve",
    descriptionKey: "provider.settings.geminiReserveDescription",
    keywords: [KEYWORDS.usageLimit],
  },
  {
    provider: "antigravity",
    key: "provider.settings.geminiBatchKey",
    descriptionKey: "provider.settings.geminiBatchKeyDescription",
  },
];

const PROVIDER_ENTRIES: ReadonlyArray<SettingsSearchEntry> = [
  ...AGENT_PROVIDERS.filter((provider) => provider !== "acp").map(
    (provider): SettingsSearchEntry => ({
      id: `provider:${provider}`,
      target: { kind: "server", section: "providers", provider },
      title: { provider },
      keywordKeys: [KEYWORDS.provider],
    }),
  ),
  ...PROVIDER_ROWS.map(
    (row): SettingsSearchEntry => ({
      id: `provider:${row.provider}:${row.key}`,
      target: { kind: "server", section: "providers", provider: row.provider, anchor: row.key },
      title: { key: row.key },
      descriptionKey: row.descriptionKey,
      keywordKeys: row.keywords,
    }),
  ),
];

const BOT_ENTRIES: ReadonlyArray<SettingsSearchEntry> = [
  {
    id: "bot:role",
    target: { kind: "bot" },
    title: { key: "settings.search.botRole.title" },
    descriptionKey: "settings.search.botRole.description",
    keywordKeys: [KEYWORDS.role],
  },
  {
    id: "bot:compaction",
    target: { kind: "bot" },
    title: { key: "agentSettings.compaction.title" },
    descriptionKey: "settings.search.botCompaction.description",
    keywordKeys: [KEYWORDS.compaction],
  },
];

export const SETTINGS_SEARCH_ENTRIES: ReadonlyArray<SettingsSearchEntry> = [
  ...APP_ENTRIES,
  ...SERVER_ENTRIES,
  ...PROVIDER_ENTRIES,
  ...BOT_ENTRIES,
];

export function settingsSearchTitle(entry: SettingsSearchEntry, text: (key: AppTextKey) => string): string {
  return "key" in entry.title ? text(entry.title.key) : agentProviderDescriptor(entry.title.provider).displayName;
}

export function settingsSearchIcon(entry: SettingsSearchEntry): typeof Settings {
  const target = entry.target;
  if (target.kind === "app") return navItem(target.tab).icon;
  if (target.kind === "server") return serverSectionIcon(target.section);
  return Bot;
}

export function settingsSearchPlace(entry: SettingsSearchEntry, text: AppTranslate): string {
  const target = entry.target;
  if (target.kind === "app") return text(navItem(target.tab).titleKey);
  if (target.kind === "bot") return text("app.settingsPage.botSettings");
  const section = text(SERVER_SECTION_TEXT[target.section].title);
  if (!target.provider || !("key" in entry.title)) return section;
  return text("app.settingsPage.resultPlace", {
    place: section,
    page: agentProviderDescriptor(target.provider).displayName,
  });
}

const SEARCH_LIMIT = 12;

export function rankSettingsSearch(
  query: string,
  entries: ReadonlyArray<SettingsSearchEntry>,
  text: (key: AppTextKey) => string,
): SettingsSearchEntry[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const score = (entry: SettingsSearchEntry) => {
    const title = settingsSearchTitle(entry, text).toLocaleLowerCase();
    if (title.startsWith(needle)) return 0;
    if (title.includes(needle)) return 1;
    if ((entry.keywordKeys ?? []).some((key) => text(key).toLocaleLowerCase().includes(needle))) return 2;
    if (entry.descriptionKey && text(entry.descriptionKey).toLocaleLowerCase().includes(needle)) return 3;
    return 4;
  };
  return entries
    .map((entry, order) => ({ entry, rank: score(entry), order }))
    .filter((scored) => scored.rank < 4)
    .sort((a, b) => a.rank - b.rank || a.order - b.order)
    .slice(0, SEARCH_LIMIT)
    .map((scored) => scored.entry);
}
