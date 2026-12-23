import type { AvatarImageInput, ServerAppearance, ServerSummary } from "@marion/contracts/ipc";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Button,
  ItemGroup,
  RefreshCw,
  SettingsSection,
  ShieldCheck,
  Sparkles,
  Tabs,
  Text,
} from "@marion/ui";
import type { ProviderOpenRequest, ProviderSettingsDetail } from "@marion/ui/features/settings/ProviderSettingsPage";
import {
  SaveBarDock,
  type SettingsCrumb,
  SettingsDialogShell,
  SettingsNavGroupLabel,
  type SettingsPagePlacement,
} from "@marion/ui/features/settings/SettingsDialogShell";
import { createSidebarSelectionGlide } from "@marion/ui/features/sidebar/sidebar-selection-glide";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { type ServerBrowserProfilesOptions, ServerBrowserProfilesPanel } from "../browser/ServerBrowserProfilesPanel";
import type { CrmHost } from "../crm/crm-port";
import { type ServerStorageOptions, ServerStoragePanel } from "../files/ServerStoragePanel";
import { type HostProviderSettings, HostProviderSettingsPanel } from "../settings/ProviderSettingsSection";
import type {
  HostClaudeCompactWindowOptions,
  ProviderClaudeCompactWindowSource,
} from "../settings/provider-claude-compact-window";
import type { HostClaudeUserSetupOptions, ProviderClaudeUserSetupSource } from "../settings/provider-claude-user-setup";
import type { HostProviderEnvironmentOptions, ProviderEnvironmentSource } from "../settings/provider-environment";
import type { HostGeminiQuotaOptions, ProviderGeminiQuotaSource } from "../settings/provider-gemini-quota";
import type { HostModelVisibilityOptions, ProviderModelVisibilitySource } from "../settings/provider-model-visibility";
import type { HostPromptCacheTtlOptions, ProviderPromptCacheSource } from "../settings/provider-prompt-cache";
import { SERVER_NAV_SECTIONS, SERVER_SECTION_TEXT } from "../settings/settings-search-index";
import { revealPanelWhenReady } from "../settings/settings-tab-activity";
import { type ServerVaultOptions, ServerVaultPanel } from "../vault/ServerVaultPanel";
import { SelectedComputer } from "./OtherComputerBots";
import { createServerAgentsSection, type ServerAgentDefaultsOptions } from "./ServerAgentsSection";
import type { ServerBrowsingMemoryOptions } from "./ServerBrowsingMemorySetting";
import { ServerCrmSetting } from "./ServerCrmSetting";
import { createServerGeneralSection } from "./ServerGeneralSection";
import {
  type HermesFolderPlace,
  type ServerImportDetail,
  type ServerImportOptions,
  ServerImportPanel,
} from "./ServerImportPanel";
import type { ServerMemoryLimitOptions } from "./ServerMemoryLimitSetting";
import type { ServerMemoryReviewOptions } from "./ServerMemoryReviewSetting";
import { createServerMemorySection } from "./ServerMemorySection";
import { type ServerPersonalityOptions, ServerPersonalitySetting } from "./ServerPersonalitySetting";
import { type ServerRoutineFeedOptions, ServerRoutineFeedPanel } from "./ServerRoutineFeedPanel";
import type { ServerSkillLearningOptions } from "./ServerSkillLearningSetting";
import type { ServerTimezoneOptions } from "./ServerTimezoneSetting";
import { type ServerTransferOptions, ServerTransferPanel } from "./ServerTransferPanel";
import type { ServerTurnLimitsOptions } from "./ServerTurnLimitsSetting";
import type { ServerSettingFocus } from "./server-settings";
import type { ServerSettingsSectionHost } from "./server-settings-section";

export interface ServerSettingsModalProps {
  open: boolean;
  platform: "darwin" | "win32" | "linux";
  server: ServerSummary;
  loading?: boolean;
  loadError?: string | null;
  restoreFocusTarget?: HTMLElement | null;
  onRetry?: (() => Promise<void>) | undefined;
  onSaveIdentity?: ((input: { serverName: string; logo?: AvatarImageInput | null }) => Promise<void>) | undefined;
  onSaveAppearance?: ((appearance: ServerAppearance | null) => Promise<void>) | undefined;
  onRotateHostKey?: (() => Promise<void>) | undefined;
  storage?: ServerStorageOptions | undefined;
  providers?: HostProviderSettings | undefined;
  onSwitchToManageProviders?: (() => void) | undefined;
  agentImport?: ServerImportOptions | undefined;
  instanceTransfer?: ServerTransferOptions | undefined;
  hostTimezone?: ServerTimezoneOptions | undefined;
  hostTurnLimits?: ServerTurnLimitsOptions | undefined;
  hostPersonality?: ServerPersonalityOptions | undefined;
  hostMemoryLimit?: ServerMemoryLimitOptions | undefined;
  memoryReview?: ServerMemoryReviewOptions | undefined;
  skillLearning?: ServerSkillLearningOptions | undefined;
  browsingMemory?: ServerBrowsingMemoryOptions | undefined;
  hostPromptCacheTtl?: HostPromptCacheTtlOptions | undefined;
  claudeUserSetup?: HostClaudeUserSetupOptions | undefined;
  claudeCompactWindow?: HostClaudeCompactWindowOptions | undefined;
  geminiQuota?: HostGeminiQuotaOptions | undefined;
  providerEnvironment?: HostProviderEnvironmentOptions | undefined;
  hostModelVisibility?: HostModelVisibilityOptions | undefined;
  agentDefaults?: ServerAgentDefaultsOptions | undefined;
  routineFeed?: ServerRoutineFeedOptions | undefined;
  browserProfiles?: ServerBrowserProfilesOptions | undefined;
  vault?: ServerVaultOptions | undefined;
  crm?: CrmHost | undefined;
  initialSection?: ServerSettingsSection | null;
  initialSectionRequest?: number | undefined;
  onSectionChange?: ((section: ServerSettingsSection) => void) | undefined;
  page: SettingsPagePlacement | undefined;
  providerRequest?: ServerSettingFocus | null | undefined;
}

export type ServerSettingsSection =
  | "general"
  | "personality"
  | "agents"
  | "memory"
  | "vault"
  | "storage"
  | "providers"
  | "import"
  | "transfer"
  | "routines"
  | "browser-profiles"
  | "experimental";
type Section = ServerSettingsSection;

const sections = SERVER_SECTION_TEXT;
const NAV_SECTIONS = SERVER_NAV_SECTIONS;

const DEFAULT_SECTION: Section = "providers";
const UNLOADED_WHEN_LEFT: ReadonlySet<Section> = new Set(["vault"]);

export function ServerSettingsModal(props: ServerSettingsModalProps) {
  const { t, errorMessage } = useText();
  const [section, setSection] = createSignal<Section>(DEFAULT_SECTION);
  const [shownSection, setShownSection] = createSignal<Section>(DEFAULT_SECTION);
  const [visited, setVisited] = createSignal<ReadonlySet<Section>>(new Set([DEFAULT_SECTION]));
  createEffect(
    () => ({ shown: section(), notify: props.onSectionChange }),
    ({ shown, notify }) => {
      notify?.(shown);
    },
  );
  const [providerDetail, setProviderDetail] = createSignal<ProviderSettingsDetail | null>(null);
  const [providerOpen, setProviderOpen] = createSignal<ProviderOpenRequest | null>(null);
  let handledProviderNonce = 0;
  createEffect(
    () => props.providerRequest,
    (request) => {
      if (request?.section !== "providers" || request.nonce === handledProviderNonce) return;
      handledProviderNonce = request.nonce;
      setProviderOpen({ provider: request.provider, nonce: request.nonce });
      const frame = window.requestAnimationFrame(() => setProviderOpen(null));
      return () => window.cancelAnimationFrame(frame);
    },
  );
  const [importDetail, setImportDetail] = createSignal<ServerImportDetail | null>(null);
  const [vaultDetail, setVaultDetail] = createSignal<SettingsCrumb | null>(null);
  const crumbDetail = () => {
    if (section() === "vault") return vaultDetail();
    if (section() === "import") return importDetail();
    if (section() === "agents") return agents.crumb();
    return section() === "providers" ? providerDetail() : null;
  };
  const [busy, setBusy] = createSignal<string | null>(null);
  const [modalElement, setModalElement] = createSignal<HTMLElement | undefined>();
  createEffect(section, (value) => {
    setVisited((kept) => (kept.has(value) ? kept : new Set(kept).add(value)));
  });
  createEffect(shownSection, () => {
    const selected = untrack(section);
    setVisited((kept) => new Set([...kept].filter((value) => value === selected || !UNLOADED_WHEN_LEFT.has(value))));
  });
  createEffect(
    () => ({ open: props.open, value: section() }),
    ({ open, value }) => {
      if (open) return;
      setVisited(new Set([value]));
      setShownSection(value);
    },
  );
  createEffect(
    () => ({ value: section(), shown: shownSection(), root: modalElement() }),
    ({ value, shown, root }) => {
      if (value === shown) return;
      if (!root) {
        setShownSection(value);
        return;
      }
      return revealPanelWhenReady(root, `.settings-modal-tab-panel[data-tab="${value}"]`, () => setShownSection(value));
    },
  );
  const menuMount = () => {
    const element = modalElement();
    return element?.closest<HTMLElement>("[data-settings-menu-layer]") ?? element;
  };
  const [navElement, setNavElement] = createSignal<HTMLElement | undefined>();
  createSidebarSelectionGlide(navElement, section, {
    activeSelector: "[data-selected]",
    rowOf: (container, key) =>
      container.querySelector<HTMLElement>(`.settings-modal-nav-item[data-key="${CSS.escape(key)}"]`),
    handoff: "instant",
  });
  const [toastHeight, setToastHeight] = createSignal(0);
  const [toastElement, setToastElement] = createSignal<HTMLElement>();
  let syncedServerId = "";

  const local = () => true;
  const hostName = () => (local() ? undefined : props.server.name);
  const configured = () => true;
  const actionsAvailable = () => local() || props.server.state === "online";
  const hermesFolderPlace = (): HermesFolderPlace | undefined => {
    if (local()) return "computer";
    return props.server !== undefined ? "server" : undefined;
  };
  function promptCacheSource(): ProviderPromptCacheSource | undefined {
    const options = props.hostPromptCacheTtl;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return {
      ...options,
      serverId: props.server.id,
      appliesToPi: local() || props.server !== undefined,
      compaction: local() || props.server !== undefined,
    };
  }
  function claudeUserSetupSource(): ProviderClaudeUserSetupSource | undefined {
    const options = props.claudeUserSetup;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return { ...options, serverId: props.server.id, remote: !local() };
  }
  function claudeCompactWindowSource(): ProviderClaudeCompactWindowSource | undefined {
    const options = props.claudeCompactWindow;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return { ...options, serverId: props.server.id };
  }
  function geminiQuotaSource(): ProviderGeminiQuotaSource | undefined {
    const options = props.geminiQuota;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return { ...options, serverId: props.server.id, batchKey: local() };
  }
  function providerEnvironmentSource(): ProviderEnvironmentSource | undefined {
    const options = props.providerEnvironment;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return { ...options, serverId: props.server.id };
  }
  function modelVisibilitySource(): ProviderModelVisibilitySource | undefined {
    const options = props.hostModelVisibility;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return { ...options, serverId: props.server.id };
  }
  function personalityOptions(): ServerPersonalityOptions | undefined {
    const options = props.hostPersonality;
    if (!options || !actionsAvailable() || props.server === undefined) return undefined;
    return options;
  }
  function crmHost(): CrmHost | undefined {
    if (!props.crm || !actionsAvailable() || props.server === undefined) return undefined;
    return props.crm;
  }
  const availableInitialSection = (): Section | null => props.initialSection ?? null;
  const published = () => !local() && props.server.state === "online";

  async function run(key: string, action: () => Promise<void>): Promise<boolean> {
    if (busy()) return false;
    setBusy(key);
    try {
      await action();
      return true;
    } catch (error) {
      actionToast.error(t("server.settings.actionFailedTitle"), {
        ...{
          description: errorMessage(error, t("server.settings.actionFailed")),
        },
      });
      return false;
    } finally {
      setBusy(null);
    }
  }

  const host: ServerSettingsSectionHost = {
    props,
    local,
    configured,
    published,
    actionsAvailable,
    menuMount,
    busy,
    run,
    showCopyError() {
      actionToast.error(t("server.settings.copyFailedTitle"), {
        ...{ description: t("server.settings.copyFailed") },
      });
    },
  };
  const general = createServerGeneralSection(host);
  const agents = createServerAgentsSection(host, () => section() === "agents");
  const memory = createServerMemorySection(host);

  const sectionSupported = (value: Section): boolean => {
    switch (value) {
      case "general":
        return !local();
      case "personality":
        return Boolean(personalityOptions());
      case "agents":
        return agents.available();
      case "memory":
        return memory.available();
      case "vault":
        return Boolean(props.vault);
      case "storage":
        return Boolean(props.storage);
      case "providers":
        return Boolean(props.providers || props.onSwitchToManageProviders);
      case "import":
        return Boolean(props.agentImport);
      case "transfer":
        return Boolean(props.instanceTransfer);
      case "routines":
        return Boolean(props.routineFeed);
      case "browser-profiles":
        return Boolean(props.browserProfiles);
      case "experimental":
        return Boolean(crmHost());
    }
  };
  const navSections = createMemo(() => NAV_SECTIONS.filter((item) => sectionSupported(item.value)));
  createEffect(
    () => ({ element: modalElement(), height: toastHeight() }),
    ({ element, height }) => {
      element?.style.setProperty("--settings-modal-floating-space", `${height}px`);
    },
  );
  const loadErrorShown = () => Boolean(props.loadError) && section() === DEFAULT_SECTION;
  createEffect(
    () => (loadErrorShown() ? toastElement() : undefined),
    (element) => {
      setToastHeight(element?.offsetHeight ?? 0);
      if (!element) return;
      const observer = new ResizeObserver(() => setToastHeight(element.offsetHeight));
      observer.observe(element);
      return () => observer.disconnect();
    },
  );
  const saveBarDocked = () => section() === "general" && general.identityDirty();

  createEffect(
    () => ({
      open: props.open,
      id: props.server.id,
      name: props.server.name,
      logoUrl: props.server.logoUrl,
      editing: general.editing(),
    }),
    ({ open, id, name, logoUrl, editing }) => {
      if (!open) return;
      if (syncedServerId !== id) {
        syncedServerId = id;
        setSection(untrack(availableInitialSection) ?? DEFAULT_SECTION);
        general.resetForServer();
        agents.resetForServer();
      }
      if (!editing) general.syncFromServer(name, logoUrl);
    },
  );

  createEffect(
    () => section() === "agents" && !agents.available(),
    (gone) => {
      if (gone) setSection(DEFAULT_SECTION);
    },
  );

  createEffect(
    () => section() === "memory" && !memory.available(),
    (gone) => {
      if (gone) setSection(DEFAULT_SECTION);
    },
  );

  createEffect(
    () => section() === "vault" && !props.vault,
    (gone) => {
      if (gone) setSection(DEFAULT_SECTION);
    },
  );

  const requestedSection = createMemo(() => (props.open ? availableInitialSection() : null));
  createEffect(
    () => ({ requested: requestedSection(), request: props.initialSectionRequest }),
    ({ requested }) => {
      if (requested) setSection(requested);
    },
  );

  createEffect(
    () => props.open && section() === "providers" && props.providers?.onShown !== undefined,
    (visible) => {
      if (visible) untrack(() => props.providers?.onShown?.());
    },
  );

  const sectionTabsProps = {
    get value() {
      return section();
    },
    orientation: "vertical" as const,
    activationMode: "manual" as const,
    onChange(value: string) {
      if (value === section()) return;
      if (
        value === "general" ||
        value === "personality" ||
        value === "agents" ||
        value === "memory" ||
        value === "vault" ||
        value === "storage" ||
        value === "providers" ||
        value === "import" ||
        value === "transfer" ||
        value === "routines" ||
        value === "browser-profiles" ||
        value === "experimental"
      )
        setSection(value);
    },
  };

  return (
    <Tabs.Root {...sectionTabsProps} class="settings-modal-tabs-root">
      <SettingsDialogShell
        class="server-settings-modal-shell"
        page={props.page}
        open={props.open}
        title={t(sections[shownSection()].title)}
        crumb={crumbDetail()}
        description={t(sections[shownSection()].description)}
        contentKey={`${props.server.id}:${shownSection()}`}
        restoreFocusTarget={props.restoreFocusTarget}
        onContentElement={(element) => setModalElement(element)}
        floatingContent={
          <Show when={loadErrorShown()}>
            <Alert
              ref={(element: HTMLElement) => setToastElement(element)}
              class="server-settings-error-toast"
              data-with-save-bar={saveBarDocked() ? "" : undefined}
              tone="danger"
              role="alert"
            >
              <AlertIcon>
                <ShieldCheck />
              </AlertIcon>
              <AlertContent>
                <AlertTitle>{t("server.settings.unavailableTitle")}</AlertTitle>
                <AlertDescription>{props.loadError}</AlertDescription>
              </AlertContent>
              <AlertActions>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  loading={props.loading}
                  onClick={() => void run("retry", props.onRetry ?? (async () => undefined))}
                >
                  <RefreshCw aria-hidden="true" />
                  {t("common.retry")}
                </Button>
              </AlertActions>
            </Alert>
          </Show>
        }
        footer={
          <SaveBarDock value={section() === "general" && general.identityDirty() ? true : null}>
            {() => (
              <section class="settings-modal-save-bar" aria-label={t("server.settings.unsavedChanges")}>
                <Text variant="caption" tone="muted">
                  {t("server.settings.changesNotSaved")}
                </Text>
                <div class="settings-modal-save-actions">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={Boolean(busy())}
                    onClick={general.resetIdentity}
                  >
                    {t("server.settings.reset")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    loading={busy() === "identity"}
                    loadingLabel={t("common.saving")}
                    disabled={Boolean(busy())}
                    onClick={() => void general.saveIdentity()}
                  >
                    {t("common.save")}
                  </Button>
                </div>
              </section>
            )}
          </SaveBarDock>
        }
        sidebar={
          <>
            <SelectedComputer />
            <Tabs.List ref={setNavElement} class="settings-modal-nav" aria-label={t("server.settings.sections")}>
              <For each={navSections()}>
                {(item, index) => {
                  const Icon = item.icon;
                  return (
                    <>
                      <Show when={item.group !== navSections()[index() - 1]?.group && item.group}>
                        {(group) => <SettingsNavGroupLabel label={t(group())} />}
                      </Show>
                      <Tabs.Trigger class="settings-modal-nav-item" value={item.value}>
                        <Icon aria-hidden="true" />
                        <span>{t(sections[item.value].title)}</span>
                      </Tabs.Trigger>
                    </>
                  );
                }}
              </For>
            </Tabs.List>
          </>
        }
      >
        <Tabs.Content
          value="general"
          forceMount={visited().has("general")}
          data-shown={shownSection() === "general" ? "" : undefined}
          class="settings-modal-tab-panel server-settings-panel"
          data-tab="general"
        >
          <general.Panel />
        </Tabs.Content>
        <Show when={memory.available()}>
          <Tabs.Content
            value="memory"
            forceMount={visited().has("memory")}
            data-shown={shownSection() === "memory" ? "" : undefined}
            class="settings-modal-tab-panel server-settings-panel"
            data-tab="memory"
          >
            <memory.Panel />
          </Tabs.Content>
        </Show>
        <Show when={personalityOptions()}>
          {(options) => (
            <Tabs.Content
              value="personality"
              forceMount={visited().has("personality")}
              data-shown={shownSection() === "personality" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="personality"
            >
              <SettingsSection title={t("server.settings.agents")}>
                <ItemGroup class="settings-modal-card">
                  <ServerPersonalitySetting
                    {...options()}
                    serverId={props.server.id}
                    disabled={Boolean(busy())}
                    menuMount={menuMount()}
                    run={run}
                  />
                </ItemGroup>
              </SettingsSection>
            </Tabs.Content>
          )}
        </Show>
        <Show when={agents.available()}>
          <Tabs.Content
            value="agents"
            forceMount={visited().has("agents")}
            data-shown={shownSection() === "agents" ? "" : undefined}
            class="settings-modal-tab-panel server-settings-panel"
            data-tab="agents"
          >
            <agents.Panel />
          </Tabs.Content>
        </Show>
        <Show when={props.vault}>
          {(vault) => (
            <Tabs.Content
              value="vault"
              forceMount={visited().has("vault")}
              data-shown={shownSection() === "vault" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="vault"
            >
              <ServerVaultPanel {...vault()} menuMount={menuMount()} onDetailChange={setVaultDetail} />
            </Tabs.Content>
          )}
        </Show>
        <Show when={props.storage}>
          {(storage) => (
            <Tabs.Content
              value="storage"
              forceMount={visited().has("storage")}
              data-shown={shownSection() === "storage" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="storage"
            >
              <ServerStoragePanel serverId={props.server.id} {...storage()} />
            </Tabs.Content>
          )}
        </Show>
        <Show when={props.providers || props.onSwitchToManageProviders}>
          <Tabs.Content
            value="providers"
            forceMount={visited().has("providers")}
            data-shown={shownSection() === "providers" ? "" : undefined}
            class="settings-modal-tab-panel server-settings-panel"
            data-tab="providers"
          >
            <Show
              when={props.providers}
              fallback={
                <Alert>
                  <AlertIcon>
                    <Sparkles />
                  </AlertIcon>
                  <AlertContent>
                    <AlertDescription>
                      {t("server.settings.providersSwitchNote", { name: props.server.name })}
                    </AlertDescription>
                  </AlertContent>
                  <AlertActions>
                    <Button type="button" size="sm" onClick={() => props.onSwitchToManageProviders?.()}>
                      {t("server.settings.providersSwitch")}
                    </Button>
                  </AlertActions>
                </Alert>
              }
            >
              {(providers) => (
                <HostProviderSettingsPanel
                  {...providers()}
                  hostName={hostName()}
                  selectMount={menuMount()}
                  onDetailChange={setProviderDetail}
                  promptCache={promptCacheSource()}
                  claudeUserSetup={claudeUserSetupSource()}
                  claudeCompactWindow={claudeCompactWindowSource()}
                  geminiQuota={geminiQuotaSource()}
                  providerEnvironment={providerEnvironmentSource()}
                  modelVisibility={modelVisibilitySource()}
                  openRequest={providerOpen()}
                />
              )}
            </Show>
          </Tabs.Content>
        </Show>
        <Show when={props.agentImport} keyed>
          {(agentImport) => (
            <Tabs.Content
              value="import"
              forceMount={visited().has("import")}
              data-shown={shownSection() === "import" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="import"
            >
              <Show when={props.server.id} keyed>
                {(serverId) => (
                  <ServerImportPanel
                    serverId={serverId}
                    {...agentImport}
                    hermes={hermesFolderPlace()}
                    onServer={!local()}
                    onOpenTransfer={props.instanceTransfer ? () => setSection("transfer") : undefined}
                    onDetailChange={setImportDetail}
                  />
                )}
              </Show>
            </Tabs.Content>
          )}
        </Show>
        <Show when={props.instanceTransfer} keyed>
          {(instanceTransfer) => (
            <Tabs.Content
              value="transfer"
              forceMount={visited().has("transfer")}
              data-shown={shownSection() === "transfer" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="transfer"
            >
              <Show when={props.server.id} keyed>
                {(serverId) => <ServerTransferPanel serverId={serverId} {...instanceTransfer} />}
              </Show>
            </Tabs.Content>
          )}
        </Show>
        <Show when={props.routineFeed}>
          {(routineFeed) => (
            <Tabs.Content
              value="routines"
              forceMount={visited().has("routines")}
              data-shown={shownSection() === "routines" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="routines"
            >
              <ServerRoutineFeedPanel
                {...routineFeed()}
                busy={busy}
                run={run}
                menuMount={menuMount}
                showCopyError={host.showCopyError}
              />
            </Tabs.Content>
          )}
        </Show>
        <Show when={props.browserProfiles}>
          {(browserProfiles) => (
            <Tabs.Content
              value="browser-profiles"
              forceMount={visited().has("browser-profiles")}
              data-shown={shownSection() === "browser-profiles" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="browser-profiles"
            >
              <ServerBrowserProfilesPanel {...browserProfiles()} menuMount={menuMount()} />
            </Tabs.Content>
          )}
        </Show>
        <Show when={crmHost()}>
          {(crm) => (
            <Tabs.Content
              value="experimental"
              forceMount={visited().has("experimental")}
              data-shown={shownSection() === "experimental" ? "" : undefined}
              class="settings-modal-tab-panel server-settings-panel"
              data-tab="experimental"
            >
              <SettingsSection title={t("server.settings.experimentalFeatures")}>
                <ItemGroup class="settings-modal-card">
                  <ServerCrmSetting host={crm()} disabled={Boolean(busy())} run={run} />
                </ItemGroup>
              </SettingsSection>
            </Tabs.Content>
          )}
        </Show>
      </SettingsDialogShell>

      <general.RotateKeyDialog />
    </Tabs.Root>
  );
}
