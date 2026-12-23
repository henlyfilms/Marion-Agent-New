import type {
  AppInfo,
  AvatarColor,
  AvatarImageInput,
  DynamicIslandGeometry,
  OwnerProfile,
  ServerNotificationLevel,
  ServerSummary,
  UpdateStatus,
} from "@marion/contracts/ipc";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  HardDrive,
  Tabs,
  TriangleAlert,
} from "@marion/ui";
import type { GeneralSettingsValue } from "@marion/ui/features/settings/app-settings";
import {
  SettingsDialogShell,
  SettingsNavGroupLabel,
  type SettingsPagePlacement,
} from "@marion/ui/features/settings/SettingsDialogShell";
import { SettingsProfileTab } from "@marion/ui/features/settings/SettingsProfileTab";
import { SettingsUpdatesTab } from "@marion/ui/features/settings/SettingsUpdatesTab";
import { createSettingsProfileStore } from "@marion/ui/features/settings/stores/profile-store";
import { createSettingsUpdatesStore } from "@marion/ui/features/settings/stores/updates-store";
import { createSidebarSelectionGlide } from "@marion/ui/features/sidebar/sidebar-selection-glide";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show, untrack } from "solid-js";
import { useI18n } from "../../i18n-context";
import { ComputerUseSetup } from "../computer-use/ComputerUseSetup";
import type { CodexLiveAccess } from "../speech/codex-live-access";
import type { LiveVoiceAccountChoice } from "./LiveVoiceAccountRow";
import { createNotificationLevelsStore } from "./notification-levels-store";
import { createProfileActivityStore } from "./profile-activity-store";
import { renderProfileShareImage } from "./profile-share-image";
import { type AgentDockSettingsModel, SettingsAgentDockTab } from "./SettingsAgentDockTab";
import { SettingsComputersTab } from "./SettingsComputersTab";
import { SettingsConnectionsTab } from "./SettingsConnectionsTab";
import { SettingsDynamicIslandTab } from "./SettingsDynamicIslandTab";
import { SettingsGeneralTab } from "./SettingsGeneralTab";
import { SettingsImportTab } from "./SettingsImportTab";
import { SettingsKeyboardTab } from "./SettingsKeyboardTab";
import { SettingsLearningTab } from "./SettingsLearningTab";
import { SettingsLinuxComputerTab } from "./SettingsLinuxComputerTab";
import { SettingsModelsTab } from "./SettingsModelsTab";
import { SettingsNotificationsTab } from "./SettingsNotificationsTab";
import { SettingsPhoneTab } from "./SettingsPhoneTab";
import { SettingsTeamTab } from "./SettingsTeamTab";
import { SettingsVoiceTab } from "./SettingsVoiceTab";
import { revealPanelWhenReady, SettingsTabActiveContext } from "./settings-tab-activity";
import { dynamicIslandSettingsShown, navItem, navItems, type SettingsTab, settingsTabShown } from "./settings-tabs";
import { createSettingsVoiceStore } from "./settings-voice-store";

export interface SettingsModalProps {
  open: boolean;
  value: GeneralSettingsValue;
  onValueChange: (value: GeneralSettingsValue) => void;
  preferencesLoadFailed?: boolean;
  onRetryPreferencesLoad?: () => void;
  appInfo: AppInfo | null;
  chatWindow?: boolean;
  builtInDisplayGeometry?: DynamicIslandGeometry | undefined;
  agentDock?: AgentDockSettingsModel | undefined;
  servers?: readonly ServerSummary[];
  onSetServerNotificationLevel?: ((serverId: string, level: ServerNotificationLevel) => Promise<void>) | undefined;
  notificationFocusRequest?: { serverId: string; nonce: number } | null | undefined;
  updateStatus: UpdateStatus;
  onUpdateAction: () => Promise<void>;
  onOpenWhatsNew?: (() => void) | undefined;
  onCancelScheduledRestart?: () => Promise<void>;
  onRestartWhenIdle?: () => Promise<void>;
  onCancelIdleRestart?: () => Promise<void>;
  onRestartNow?: () => Promise<void>;
  account: OwnerProfile;
  onUpdateAccountName: (name: string) => Promise<void>;
  onUpdateAccountAvatar: (image: AvatarImageInput | null) => Promise<void>;
  onSetChatColor: (color: AvatarColor | null) => Promise<void>;
  processAvatarFile?: (file: File) => Promise<AvatarImageInput>;
  codexLiveAccess?: CodexLiveAccess | undefined;
  liveVoiceAccount?: LiveVoiceAccountChoice | undefined;
  onConnectCodex?: (() => void) | undefined;
  onTestNotification?: () => void | Promise<void>;
  onOpenNotificationSettings?: () => void | Promise<void>;
  restoreFocusTarget?: HTMLElement | null;
  initialTab?: SettingsTab | undefined;
  openTab?: SettingsTab | undefined;
  onOpenAgentsAndData?: (() => void) | undefined;
  page: SettingsPagePlacement | undefined;
}

export function SettingsModal(props: SettingsModalProps) {
  const i18n = useI18n();
  const firstTab = untrack(() => props.initialTab) ?? "general";
  const [activeTab, setActiveTab] = createSignal<SettingsTab>(firstTab);
  const [shownTab, setShownTab] = createSignal<SettingsTab>(firstTab);
  const [visited, setVisited] = createSignal<ReadonlySet<SettingsTab>>(new Set([firstTab]));
  const [navElement, setNavElement] = createSignal<HTMLElement | undefined>();
  const [modalElement, setModalElement] = createSignal<HTMLElement | undefined>();
  const menuMount = () => {
    const element = modalElement();
    return element?.closest<HTMLElement>("[data-settings-menu-layer]") ?? element;
  };
  createSidebarSelectionGlide(navElement, activeTab, {
    activeSelector: "[data-selected]",
    rowOf: (container, key) =>
      container.querySelector<HTMLElement>(`.settings-modal-nav-item[data-key="${CSS.escape(key)}"]`),
    handoff: "instant",
  });
  const profile = createSettingsProfileStore(props);
  const profileActivity = createProfileActivityStore(
    () => props.open && activeTab() === "profile",
    (stats) => renderProfileShareImage(props.account, stats),
  );
  const updates = createSettingsUpdatesStore(props);
  const voice = createSettingsVoiceStore(() => props.open && activeTab() === "voice");
  const notificationLevels = createNotificationLevelsStore({
    visible: () => props.open && activeTab() === "notifications",
    servers: () => props.servers ?? [],
  });
  const platform = createMemo(() => props.appInfo?.platform);
  const chatWindow = createMemo(() => props.chatWindow === true);
  const agentDockAvailable = createMemo(() => props.agentDock !== undefined);
  const dynamicIslandShown = createMemo(() => dynamicIslandSettingsShown(platform(), chatWindow()));
  const agentDockShown = createMemo(
    () => settingsTabShown("agent-dock", { platform: platform(), chatWindow: chatWindow() }) && agentDockAvailable(),
  );
  const visibleNavItems = createMemo(() =>
    navItems.filter(
      (item) =>
        settingsTabShown(item.value, { platform: platform(), chatWindow: chatWindow() }) &&
        (item.value !== "agent-dock" || agentDockAvailable()),
    ),
  );

  function selectTab(tab: SettingsTab): void {
    if (tab === activeTab()) return;
    setActiveTab(tab);
    setVisited((kept) => (kept.has(tab) ? kept : new Set(kept).add(tab)));
  }

  createEffect(
    () => (props.open ? props.openTab : undefined),
    (tab) => {
      if (tab) selectTab(tab);
    },
  );

  createEffect(
    () => ({ open: props.open, tab: activeTab() }),
    ({ open, tab }) => {
      if (open) return;
      setVisited(new Set([tab]));
      setShownTab(tab);
    },
  );

  createEffect(
    () => ({ tab: activeTab(), shown: shownTab(), root: modalElement() }),
    ({ tab, shown, root }) => {
      if (tab === shown) return;
      if (!root) {
        setShownTab(tab);
        return;
      }
      return revealPanelWhenReady(root, `.settings-modal-tab-panel[data-tab="${tab}"]`, () => setShownTab(tab));
    },
  );

  const title = () => i18n.t(navItem(shownTab()).titleKey);
  const description = () => i18n.t(navItem(shownTab()).descriptionKey);

  const tabsProps = {
    get value() {
      return activeTab();
    },
    onChange(value: string) {
      if (
        value === "general" ||
        value === "models" ||
        value === "team" ||
        value === "connections" ||
        value === "phone" ||
        value === "computers" ||
        value === "linux-computer" ||
        value === "import" ||
        value === "learning" ||
        value === "appearance" ||
        value === "app-behavior" ||
        value === "notifications" ||
        value === "voice" ||
        value === "keyboard" ||
        (value === "dynamic-island" && dynamicIslandShown()) ||
        (value === "agent-dock" && agentDockShown()) ||
        value === "computer-use" ||
        value === "profile" ||
        value === "updates"
      ) {
        selectTab(value);
      }
    },
    orientation: "vertical" as const,
    activationMode: "manual" as const,
  };

  function Panel(panelProps: { value: SettingsTab; class?: string; children: JSX.Element }): JSX.Element {
    return (
      <Tabs.Content
        value={panelProps.value}
        forceMount={visited().has(panelProps.value)}
        class={["settings-modal-tab-panel", panelProps.class]}
        data-tab={panelProps.value}
        data-shown={shownTab() === panelProps.value ? "" : undefined}
      >
        <SettingsTabActiveContext value={() => activeTab() === panelProps.value}>
          {panelProps.children}
        </SettingsTabActiveContext>
      </Tabs.Content>
    );
  }

  const preferencesLoadError = () => (
    <Show when={props.preferencesLoadFailed}>
      <Alert tone="danger" role="alert">
        <AlertIcon>
          <TriangleAlert aria-hidden="true" />
        </AlertIcon>
        <AlertContent>
          <AlertDescription>{i18n.t("settings.preferences.loadFailed")}</AlertDescription>
        </AlertContent>
        <Show when={props.onRetryPreferencesLoad}>
          {(retry) => (
            <AlertActions>
              <Button type="button" variant="outline" size="sm" onClick={() => retry()()}>
                {i18n.t("common.retry")}
              </Button>
            </AlertActions>
          )}
        </Show>
      </Alert>
    </Show>
  );

  function updateSetting<Key extends keyof GeneralSettingsValue>(key: Key, value: GeneralSettingsValue[Key]): void {
    props.onValueChange({ ...props.value, [key]: value });
  }

  function updateSettings(patch: Partial<GeneralSettingsValue>): void {
    props.onValueChange({ ...props.value, ...patch });
  }

  return (
    <Tabs.Root {...tabsProps} class="settings-modal-tabs-root">
      <SettingsDialogShell
        class="app-settings-modal-shell"
        page={props.page}
        open={props.open}
        title={title()}
        description={description()}
        contentKey={shownTab()}
        restoreFocusTarget={props.restoreFocusTarget}
        onContentElement={setModalElement}
        sidebar={
          <Tabs.List ref={setNavElement} class="settings-modal-nav" aria-label={i18n.t("settings.sections.label")}>
            <For each={visibleNavItems()}>
              {(item, index) => {
                const NavIcon = item.icon;
                return (
                  <>
                    <Show when={item.group !== visibleNavItems()[index() - 1]?.group && item.group}>
                      {(group) => <SettingsNavGroupLabel label={i18n.t(group())} />}
                    </Show>
                    <Tabs.Trigger
                      class="settings-modal-nav-item"
                      value={item.value}
                      aria-current={activeTab() === item.value ? "page" : undefined}
                    >
                      <NavIcon aria-hidden="true" />
                      <span>{i18n.t(item.titleKey)}</span>
                    </Tabs.Trigger>
                  </>
                );
              }}
            </For>
            <Show when={props.onOpenAgentsAndData}>
              {(open) => (
                <Button
                  variant="ghost"
                  type="button"
                  class="settings-modal-nav-item"
                  onClick={(event) => {
                    event.preventDefault();
                    open()();
                  }}
                >
                  <HardDrive aria-hidden="true" />
                  <span>{i18n.t("settings.tab.agentsAndData.title")}</span>
                </Button>
              )}
            </Show>
          </Tabs.List>
        }
      >
        <Panel value="general">
          {preferencesLoadError()}
          <SettingsGeneralTab
            part="general"
            value={props.value}
            variant={props.appInfo?.variant ?? "production"}
            platform={props.appInfo?.platform}
            onUpdateSetting={updateSetting}
            onUpdateSettings={updateSettings}
            selectMount={menuMount()}
            chatColor={props.account.chatColor ?? null}
            onSetChatColor={props.onSetChatColor}
          />
        </Panel>

        <Panel value="appearance">
          {preferencesLoadError()}
          <SettingsGeneralTab
            part="appearance"
            value={props.value}
            variant={props.appInfo?.variant ?? "production"}
            platform={props.appInfo?.platform}
            onUpdateSetting={updateSetting}
            onUpdateSettings={updateSettings}
            selectMount={menuMount()}
            chatColor={props.account.chatColor ?? null}
            onSetChatColor={props.onSetChatColor}
          />
        </Panel>

        <Panel value="app-behavior">
          {preferencesLoadError()}
          <SettingsGeneralTab
            part="app-behavior"
            value={props.value}
            variant={props.appInfo?.variant ?? "production"}
            platform={props.appInfo?.platform}
            onUpdateSetting={updateSetting}
            onUpdateSettings={updateSettings}
            selectMount={menuMount()}
            chatColor={props.account.chatColor ?? null}
            onSetChatColor={props.onSetChatColor}
          />
        </Panel>

        <Panel value="notifications">
          {preferencesLoadError()}
          <SettingsNotificationsTab
            value={props.value}
            onUpdateSetting={updateSetting}
            onUpdateSettings={updateSettings}
            onTestNotification={props.onTestNotification}
            onOpenNotificationSettings={
              props.appInfo?.platform === "darwin" || props.appInfo?.platform === "win32"
                ? props.onOpenNotificationSettings
                : undefined
            }
            levels={notificationLevels}
            onSetServerLevel={(serverId, level) =>
              props.onSetServerNotificationLevel?.(serverId, level) ?? Promise.resolve()
            }
            focusRequest={props.notificationFocusRequest}
            menuMount={menuMount()}
          />
        </Panel>

        <Panel value="voice">
          <SettingsVoiceTab
            store={voice}
            selectMount={menuMount()}
            codexLiveAccess={props.codexLiveAccess}
            onConnectCodex={props.onConnectCodex}
            liveVoiceAccount={props.liveVoiceAccount}
            platform={props.appInfo?.platform}
          />
        </Panel>

        <Panel value="models">
          <SettingsModelsTab selectMount={menuMount()} />
        </Panel>

        <Panel value="connections">
          <SettingsConnectionsTab selectMount={menuMount()} />
        </Panel>

        <Panel value="phone">
          <SettingsPhoneTab />
        </Panel>

        <Panel value="computers">
          <SettingsComputersTab selectMount={menuMount()} />
        </Panel>

        <Panel value="team">
          <SettingsTeamTab />
        </Panel>

        <Panel value="keyboard">
          <SettingsKeyboardTab />
        </Panel>

        <Show when={dynamicIslandShown()}>
          <Panel value="dynamic-island">
            {preferencesLoadError()}
            <SettingsDynamicIslandTab
              value={props.value}
              variant={props.appInfo?.variant ?? "production"}
              platform={props.appInfo?.platform}
              builtInDisplayGeometry={props.builtInDisplayGeometry}
              servers={props.servers ?? []}
              onUpdateSetting={updateSetting}
              onUpdateSettings={updateSettings}
            />
          </Panel>
        </Show>

        <Show when={agentDockShown() && props.agentDock}>
          {(model) => (
            <Panel value="agent-dock">
              <SettingsAgentDockTab model={model()} selectMount={menuMount()} />
            </Panel>
          )}
        </Show>

        <Panel value="computer-use">
          <ComputerUseSetup variant="settings" active={activeTab() === "computer-use"} />
        </Panel>

        <Panel value="linux-computer">
          <SettingsLinuxComputerTab />
        </Panel>

        <Panel value="learning">
          <SettingsLearningTab />
        </Panel>

        <Panel value="import">
          <SettingsImportTab />
        </Panel>

        <Panel value="profile" class="profile-panel">
          <SettingsProfileTab store={profile} account={props.account} activity={profileActivity} />
        </Panel>

        <Panel value="updates">
          {preferencesLoadError()}
          <SettingsUpdatesTab
            store={updates}
            onOpenWhatsNew={props.onOpenWhatsNew}
            value={props.value}
            onUpdateSetting={updateSetting}
            selectMount={menuMount()}
          />
        </Panel>
      </SettingsDialogShell>
    </Tabs.Root>
  );
}
