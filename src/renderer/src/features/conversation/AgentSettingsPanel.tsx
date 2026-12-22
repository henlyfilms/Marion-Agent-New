import {
  type AgentBrowserProfile,
  agentAutomationAllowed,
  agentNotificationLevelMap,
  type BrowserProfileSummary,
  type BrowserProxyComputer,
  type BrowserProxySummary,
  DEFAULT_AGENT_DEFAULTS,
  type FilePreview,
  type ServerNotificationLevel,
  type TestRoutineInput,
  userAssignedSkills,
} from "@marion/contracts/ipc";
import {
  Blocks,
  BookMarked,
  CalendarClock,
  FileText,
  Folder,
  Gauge,
  ListChecks,
  Monitor,
  Puzzle,
  Table2,
} from "@marion/ui";
import { SettingsLinkGroup, SettingsLinkRow } from "@marion/ui/components/SettingsPanel";
import type { AgentProfile } from "@marion/ui/data";
import type { BrowserProfileSelectProfile } from "@marion/ui/features/browser/BrowserProfileSelect";
import { browserProfileProxyNames } from "@marion/ui/features/browser/BrowserProxies";
import {
  type AgentInstructionsCalls,
  type AgentInstructionsDraft,
  type AgentInstructionsDrafts,
  AgentInstructionsView,
} from "@marion/ui/features/conversation/AgentInstructionsView";
import {
  AgentSessionSettings,
  type AgentSessionSettingsApi,
} from "@marion/ui/features/conversation/AgentSessionSettings";
import SharedAgentSettingsPanel, {
  type AgentBrowserProfileOptions,
  type AgentNotificationLevelOptions,
  type AgentSettingsPanelProps as SharedAgentSettingsPanelProps,
} from "@marion/ui/features/conversation/AgentSettingsPanel";
import type { AgentSettingLinkId, AgentSettingReveal } from "@marion/ui/features/conversation/agent-setting-links";
import { agentFilesLinkValue } from "@marion/ui/features/files/AgentFilesView";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, createStore, onCleanup, Show, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { createSidePanelWidth, readSidePanelWidth, saveSidePanelWidth } from "../../components/side-panel-width";
import { agentSkillCalls, skillsPort } from "../../skills-port";
import type { BrowserProfileCalls } from "../browser/browser-profiles-port";
import { createBrowserProfilesStore } from "../browser/stores/browser-profiles-store";
import { type AgentFilesOptions, AgentFilesSettings } from "../files/AgentFilesSettings";
import { filesPort } from "../files/files-port";
import { createStorageUsage } from "../files/storage-usage";
import { AgentLinuxComputerView } from "../linux-computer/AgentLinuxComputerView";
import { AgentMissionsView, missionDrafts } from "../missions/AgentMissionsView";
import { finishMissionsOpenRequest, missionsOpenRequest } from "../missions/mission-open-request";
import { createMissionsStore } from "../missions/missions-store";
import { AgentMemoriesSettings } from "./AgentMemoriesSettings";
import { AgentRoutinesSettings, type RoutineSelectionRequest, routineDrafts } from "./AgentRoutinesSettings";
import { AgentSkillsModal, type AgentSkillsMode, type SkillDetail } from "./AgentSkillsModal";
import { conversationPort, type SharedTableCalls } from "./conversation-port";
import type { AgentNotificationLevelCalls } from "./conversation-runtime";
import { createLeaveGuards, type RegisterLeaveGuard } from "./detail-leave-guard";
import { createEditorDrafts } from "./editor-drafts";
import { agentMemoriesPort, type MemoriesPort } from "./memories-port";
import type { EventRoutinesApi } from "./routine-webhooks-api";
import { agentRoutinesPort, eventRoutinesPort, type RoutinesPort } from "./routines-port";
import { SharedTablesModal } from "./SharedTablesModal";

interface AgentSettingsPanelProps
  extends Omit<
    SharedAgentSettingsPanelProps,
    | "width"
    | "onResize"
    | "onResizeEnd"
    | "links"
    | "detailOpen"
    | "children"
    | "browserProfiles"
    | "notificationLevel"
    | "reveal"
  > {
  localHost?: boolean;
  sessionSettingsEditable?: boolean;
  memoryLimit?: number | undefined;
  onOpenUsage?: ((trigger: HTMLButtonElement) => void) | undefined;
  onOpenApps?: (() => void) | undefined;
  registerLeaveGuard?: RegisterLeaveGuard | undefined;
  onWidthChange: (width: number) => void;
  skillSelectionRequest?: { skillId: string } | null | undefined;
  onSkillsClosed?: (() => void) | undefined;
  instructionsFile?: AgentInstructionsCalls | undefined;
  instructionsRequest?: { agentId: string } | null | undefined;
  settingReveal?: AgentSettingReveal | null | undefined;
  onSettingRevealHandled?: ((nonce: number) => void) | undefined;
  routineSelectionRequest?: RoutineSelectionRequest | null | undefined;
  onRoutineSelectionRequestHandled?: ((nonce: number) => void) | undefined;
  onOpenRoutineRun?: ((messageId: string, routineId?: string) => void) | undefined;
  onOpenRoutineThread?: ((routineId: string) => Promise<boolean>) | undefined;
  skillsMode?: AgentSkillsMode | undefined;
  skillsServerId?: string | undefined;
  skillsMarketplaceOpen?: boolean | undefined;
  workspaceCovered?: boolean | undefined;
  tablesVisible?: boolean | undefined;
  agents?: readonly AgentProfile[] | undefined;
  eventRoutines?: EventRoutinesApi | undefined;
  routineRunCommand?: ((input: TestRoutineInput) => Promise<string>) | undefined;
  onCreateSkill?: (() => void) | undefined;
  onTrySkill?: ((skill: SkillDetail) => void) | undefined;
  previewWorkspaceFile?: ((path: string) => Promise<FilePreview>) | undefined;
  onAddFromMarketplace?: ((agentId: string) => void) | undefined;
  files?: AgentFilesOptions | undefined;
  browserProfileCalls?: BrowserProfileCalls | undefined;
  onManageBrowserProfiles?: ((trigger: HTMLElement) => void) | undefined;
  notificationLevelCalls?: AgentNotificationLevelCalls | undefined;
  serverNotificationLevel?: ServerNotificationLevel | undefined;
  onOpenNotificationSettings?: ((trigger: HTMLElement) => void) | undefined;
}

export type { AgentSkillsMode };

const instructionsDrafts = createEditorDrafts<AgentInstructionsDraft>();

type SettingsDetail = "instructions" | "memories" | "skills" | "routines" | "missions";

function profilesWithProxies(
  state: {
    profiles: readonly BrowserProfileSummary[] | undefined;
    proxies: readonly BrowserProxySummary[] | undefined;
    computers: readonly BrowserProxyComputer[] | undefined;
  },
  t: ReturnType<typeof useText>["t"],
): BrowserProfileSelectProfile[] | undefined {
  const names = browserProfileProxyNames(state.proxies ?? [], state.computers ?? [], t);
  return state.profiles?.map((profile) => ({ ...profile, proxy: names.get(profile.id) }));
}

const handledInstructionsRequests = new WeakSet<object>();

export default function AgentSettingsPanel(props: AgentSettingsPanelProps) {
  const { t, errorMessage } = useText();
  const sessionSettings = createMemo((): AgentSessionSettingsApi | undefined => {
    if (!props.sessionSettingsEditable) return undefined;
    const serverId = props.skillsServerId;
    const api = conversationPort().agent;
    return {
      read: (agentId) => api.readAgentSessionSettings(agentId, serverId),
      set: (input) => api.setAgentSessionSetting(input, serverId),
      reset: (input) => api.resetAgentSessionSetting(input, serverId),
      subscribe: (agentId, listener) =>
        api.onScopedEvent((scoped) => {
          if (
            scoped.serverId === serverId &&
            scoped.event.type === "agent-session-settings-changed" &&
            scoped.event.agentId === agentId
          )
            listener();
        }),
    };
  });
  const [panelWidth, setPanelWidth] = createSidePanelWidth();
  const [missionsOpenFor, setMissionsOpenFor] = createSignal<string | null>(null);
  const missions = createMissionsStore(() => (props.localHost ? props.agent.id : null));
  const missionsOpen = () => missionsOpenFor() === props.agent.id;
  const draftServerId = () => props.skillsServerId ?? "";
  const currentAgentId = createMemo(() => props.agent.id);
  const detailGuards = createMemo(() => {
    currentAgentId();
    return createLeaveGuards();
  });
  const registerDetailGuard: RegisterLeaveGuard = (guard) => untrack(detailGuards).register(guard);
  const leaveDetails = (done: () => void) => untrack(detailGuards).leave(done);
  const instructionsDraftCalls: AgentInstructionsDrafts = {
    read: (agentId) => instructionsSlot(agentId).read(),
    write: (agentId, written) => instructionsSlot(agentId).write(written),
    clear: (agentId) => instructionsSlot(agentId).clear(),
  };
  function instructionsSlot(agentId: string) {
    return instructionsDrafts.slot(untrack(draftServerId), agentId);
  }
  const [draft, setDraft] = createStore({
    tables: { count: 0, open: false },
    memories: { count: 0, open: false },
    routines: { count: 0, open: false },
    files: { open: false },
    instructions: { open: false },
    linuxComputer: { open: false },
    skills: { count: 0, open: false, reopenAfterMarketplace: false },
  });
  const browserProfiles = createMemo(() => {
    const calls = props.browserProfileCalls;
    return calls ? createBrowserProfilesStore(() => calls) : undefined;
  });
  const [hostChoice, setHostChoice] = createSignal<AgentBrowserProfile | undefined>(undefined);
  let choiceRequest = 0;
  createEffect(
    () => ({
      store: props.workspaceCovered === true ? undefined : browserProfiles(),
      calls: props.browserProfileCalls,
      agentId: props.agent.id,
      local: props.localHost === true,
    }),
    ({ store, calls, agentId, local }) => {
      ++choiceRequest;
      setHostChoice(undefined);
      if (!store || !calls) return;
      const failed = (error: unknown) => actionToast.error(errorMessage(error, t("browser.profiles.loadFailed")));
      const readChoice = (report: (error: unknown) => void) => {
        const request = ++choiceRequest;
        calls
          .readAgent(agentId)
          .then((choice) => {
            if (request === choiceRequest) setHostChoice(choice);
          })
          .catch(report);
      };
      store.refresh().catch(failed);
      if (local) return store.follow();
      readChoice(failed);
      return store.follow(() => readChoice(() => undefined));
    },
  );
  const browserProfileOptions = (): AgentBrowserProfileOptions | undefined => {
    const store = browserProfiles();
    const manage = props.onManageBrowserProfiles;
    const current = hostChoice();
    if (!store || !manage || (!props.localHost && !current)) return undefined;
    return {
      profiles: profilesWithProxies(store.state, t),
      current,
      onChange: async (agentId, profile) => {
        const saved = await store.assign(agentId, profile);
        if (!props.localHost && agentId === props.agent.id) setHostChoice(saved);
      },
      onCreate: store.create,
      onManage: manage,
    };
  };
  const memoriesPort = createMemo(() => agentMemoriesPort(props.agent.id, props.agent.name, props.memoryLimit ?? null));
  const legacyRoutinesPort = createMemo(() =>
    agentRoutinesPort(
      props.agent.id,
      (
        props.localHost === true
          ? agentAutomationAllowed(props.agent, props.agentDefaults ?? DEFAULT_AGENT_DEFAULTS)
          : props.agent.allowAutomation === true
      )
        ? props.routineRunCommand
        : undefined,
      props.localHost === true,
      undefined,
      props.localHost === true,
      props.localHost === true,
    ),
  );
  const routinesPort = createMemo(() => {
    const eventApi = props.eventRoutines;
    return eventApi
      ? eventRoutinesPort({ kind: "agent", id: props.agent.id }, eventApi, legacyRoutinesPort())
      : legacyRoutinesPort();
  });
  const skillsMode = () => props.skillsMode ?? "mutable";
  const tableCalls = (): SharedTableCalls => conversationPort().agent;
  const skillCalls = () => agentSkillCalls(skillsMode() === "host" ? props.skillsServerId : undefined);
  const storage = createStorageUsage(
    () => {
      const files = props.files;
      return files ? { serverId: files.serverId, input: { scope: "agent", agentId: props.agent.id } } : null;
    },
    () => props.files?.calls ?? filesPort(),
  );
  let lastSkillsMarketplaceOpen = untrack(() => props.skillsMarketplaceOpen === true);
  createEffect(
    () => panelWidth(),
    (width) => {
      props.onWidthChange(width);
    },
  );

  const [ownLevels, setOwnLevels] = createSignal<ReadonlyMap<string, ServerNotificationLevel> | undefined>(undefined);
  let levelsRequest = 0;
  let levelsCalls: AgentNotificationLevelCalls | undefined;
  createEffect(
    () => ({ calls: props.notificationLevelCalls, agentId: currentAgentId() }),
    ({ calls }) => {
      const request = ++levelsRequest;
      if (calls !== levelsCalls) {
        levelsCalls = calls;
        setOwnLevels(undefined);
      }
      if (!calls) return;
      calls.list().then(
        (snapshot) => {
          if (request === levelsRequest) setOwnLevels(agentNotificationLevelMap(snapshot));
        },
        () => undefined,
      );
    },
  );
  createEffect(
    () => props.notificationLevelCalls,
    (calls) => {
      if (!calls?.subscribe) return;
      return calls.subscribe((snapshot) => {
        if (calls === levelsCalls) {
          ++levelsRequest;
          setOwnLevels(agentNotificationLevelMap(snapshot));
        }
      });
    },
  );
  const notificationLevelOptions = (): AgentNotificationLevelOptions | undefined => {
    const open = props.onOpenNotificationSettings;
    const levels = ownLevels();
    if (!open || !levels) return undefined;
    return {
      current: levels.get(props.agent.id) ?? null,
      serverLevel: props.serverNotificationLevel ?? "all",
      onOpen: open,
    };
  };
  createEffect(
    () => ({
      agentId: currentAgentId(),
    }),
    ({ agentId }) => {
      const serverId = untrack(draftServerId);
      setMissionsOpenFor(missionDrafts.kept(serverId, agentId) ? agentId : null);
      setDraft((state) => {
        state.tables.open = false;
        state.memories.open = false;
        state.routines.open = routineDrafts.kept(serverId, agentId);
        state.files.open = false;
        state.instructions.open = instructionsDrafts.kept(serverId, agentId);
        state.skills.open = false;
        state.skills.reopenAfterMarketplace = false;
        state.linuxComputer.open = false;
      });
      void tableCalls()
        .listTables()
        .catch(() => [])
        .then((items) => {
          setDraft((state) => {
            state.tables.count = items.length;
          });
        });
      void untrack(() => loadSkillsCount(agentId));
      untrack(() => loadMemoriesCount(memoriesPort()));
      untrack(() => loadRoutinesCount(routinesPort()));
    },
  );

  createEffect(
    () => ({
      memories: memoriesPort(),
      routines: routinesPort(),
    }),
    ({ memories, routines }) => {
      const stopMemories = memories.subscribe(() => loadMemoriesCount(memories));
      const stopRoutines = routines.subscribe(() => loadRoutinesCount(routines));
      return () => {
        stopMemories?.();
        stopRoutines?.();
      };
    },
  );

  function loadMemoriesCount(port: MemoriesPort): void {
    void port
      .list()
      .catch(() => [])
      .then((items) => {
        setDraft((state) => {
          state.memories.count = items.length;
        });
      });
  }

  function loadRoutinesCount(port: RoutinesPort): void {
    void port
      .list()
      .catch(() => [])
      .then((items) => {
        setDraft((state) => {
          state.routines.count = items.length;
        });
      });
  }

  createEffect(
    () => [props.agent.id, skillsMode(), skillCalls()] as const,
    ([agentId, mode, calls]) => {
      if (mode === "hidden" || !calls.onChanged) return;
      return calls.onChanged((changedId) => {
        if (changedId === agentId) void loadSkillsCount(agentId);
      });
    },
  );

  async function loadSkillsCount(agentId: string): Promise<void> {
    if (skillsMode() === "hidden") {
      setDraft((state) => {
        state.skills.count = 0;
      });
      return;
    }
    try {
      const items =
        skillsMode() === "readonly"
          ? await skillsPort().agent.listInstalledSkills(agentId)
          : await skillCalls().listInstalled(agentId);
      setDraft((state) => {
        state.skills.count = userAssignedSkills(items).length;
      });
    } catch {
      setDraft((state) => {
        state.skills.count = 0;
      });
    }
  }

  createEffect(
    () => ({
      open: props.skillsMarketplaceOpen === true,
      covered: untrack(() => props.workspaceCovered === true),
    }),
    ({ open, covered }) => {
      if (lastSkillsMarketplaceOpen && !open && untrack(() => draft.skills.reopenAfterMarketplace)) {
        setDraft((state) => {
          state.skills.reopenAfterMarketplace = false;
          state.skills.open = !covered;
        });
      }
      lastSkillsMarketplaceOpen = open;
    },
  );

  createEffect(
    () => ({ request: missionsOpenRequest(), agentId: currentAgentId(), local: props.localHost === true }),
    ({ request, agentId, local }) => {
      if (!request || request.agentId !== agentId || !local) return;
      finishMissionsOpenRequest(request.nonce);
      untrack(() => {
        if (!missionsOpen()) leaveDetails(() => openDetail("missions"));
      });
    },
  );

  createEffect(
    () => ({ request: props.routineSelectionRequest, agentId: currentAgentId() }),
    ({ request, agentId }, previous) => {
      if (!request) return;
      untrack(() => {
        if (previous?.agentId !== agentId || !draft.routines.open) leaveDetails(() => openDetail("routines"));
      });
    },
  );

  const skillSelectionRequest = createMemo(() => props.skillSelectionRequest);
  createEffect(skillSelectionRequest, (request) => {
    if (request)
      setDraft((state) => {
        state.skills.open = true;
      });
  });

  const instructionsRequest = createMemo(() => props.instructionsRequest);
  createEffect(
    () => ({ request: instructionsRequest(), agentId: currentAgentId() }),
    ({ request, agentId }, previous) => {
      if (!request || request.agentId !== agentId || handledInstructionsRequests.has(request)) return;
      handledInstructionsRequests.add(request);
      untrack(() => {
        if (previous?.agentId !== agentId || !draft.instructions.open) leaveDetails(() => openDetail("instructions"));
      });
    },
  );

  const settingReveal = createMemo(() => props.settingReveal);
  const [panelReveal, setPanelReveal] = createSignal<AgentSettingReveal | null>(null);
  const releaseLeaveGuard = untrack(() => props.registerLeaveGuard?.(leaveDetails));
  onCleanup(() => releaseLeaveGuard?.());
  createEffect(settingReveal, (request) => {
    if (!request) return;
    props.onSettingRevealHandled?.(request.nonce);
    untrack(() => leaveDetails(() => revealSetting(request)));
  });
  function revealSetting(request: AgentSettingReveal): void {
    const detail = revealDetail(request.settingId);
    openDetail(detail);
    setPanelReveal(detail === "skills" ? null : request);
  }
  function openDetail(detail: SettingsDetail | null): void {
    setMissionsOpenFor(detail === "missions" ? props.agent.id : null);
    setDraft((state) => {
      state.instructions.open = detail === "instructions";
      state.memories.open = detail === "memories";
      state.skills.open = detail === "skills";
      state.routines.open = detail === "routines";
      state.files.open = false;
      state.linuxComputer.open = false;
    });
  }
  function revealDetail(settingId: AgentSettingLinkId): Exclude<SettingsDetail, "missions"> | null {
    if (settingId === "agent.instructions" && props.instructionsFile) return "instructions";
    if (settingId === "agent.memories") return "memories";
    if (settingId === "agent.skills" && skillsMode() !== "hidden") return "skills";
    if (settingId === "agent.routines") return "routines";
    return null;
  }

  return (
    <SharedAgentSettingsPanel
      {...props}
      reveal={panelReveal()}
      browserProfiles={browserProfileOptions()}
      notificationLevel={notificationLevelOptions()}
      width={panelWidth()}
      onResize={setPanelWidth}
      onResizeEnd={saveSidePanelWidth}
      preferredWidth={readSidePanelWidth}
      onUnshownSaveError={(message) =>
        actionToast.error(message, {
          id: "agent-settings-save-failed",
        })
      }
      detailOpen={
        missionsOpen() ||
        draft.routines.open ||
        draft.files.open ||
        draft.memories.open ||
        draft.instructions.open ||
        draft.linuxComputer.open
      }
      links={
        <>
          <Show when={sessionSettings()}>
            {(api) => (
              <AgentSessionSettings
                agentId={props.agent.id}
                providerIdentity={`${props.runtimeSettings.provider}:${props.runtimeSettings.model}`}
                api={api()}
              />
            )}
          </Show>
          <SettingsLinkGroup inset title={t("agentSettings.groups.knows")}>
            <Show when={props.instructionsFile}>
              <SettingsLinkRow
                icon={<FileText aria-hidden="true" />}
                label={t("agentSettings.instructions")}
                onClick={() =>
                  setDraft((state) => {
                    state.instructions.open = true;
                  })
                }
              />
            </Show>
            <SettingsLinkRow
              icon={<BookMarked aria-hidden="true" />}
              label={t("agentSettings.links.memories")}
              value={t("agentSettings.links.memoriesCount", { count: draft.memories.count })}
              onClick={() =>
                setDraft((state) => {
                  state.memories.open = true;
                })
              }
            />
            <Show when={skillsMode() !== "hidden"}>
              <SettingsLinkRow
                icon={<Puzzle aria-hidden="true" />}
                label={t("agentSettings.links.skills")}
                value={t("agentSettings.links.skillsCount", { count: draft.skills.count })}
                onClick={() =>
                  setDraft((state) => {
                    state.skills.open = true;
                  })
                }
              />
            </Show>
            <Show when={props.files}>
              <SettingsLinkRow
                icon={<Folder aria-hidden="true" />}
                label={t("agentSettings.links.files")}
                value={storage.state.usage ? agentFilesLinkValue(storage.state.usage.breakdown) : undefined}
                onClick={() =>
                  setDraft((state) => {
                    state.files.open = true;
                  })
                }
              />
            </Show>
            <Show when={props.tablesVisible !== false}>
              <SettingsLinkRow
                icon={<Table2 aria-hidden="true" />}
                label={t("agentSettings.links.tables")}
                value={t("agentSettings.links.tablesCount", { count: draft.tables.count })}
                onClick={() =>
                  setDraft((state) => {
                    state.tables.open = true;
                  })
                }
              />
            </Show>
          </SettingsLinkGroup>
          <SettingsLinkGroup inset title={t("agentSettings.groups.does")}>
            <Show when={props.localHost}>
              <SettingsLinkRow
                icon={<Monitor aria-hidden="true" />}
                label={t("agentSettings.linuxComputer.title")}
                onClick={() =>
                  setDraft((state) => {
                    state.linuxComputer.open = true;
                  })
                }
              />
            </Show>
            <SettingsLinkRow
              icon={<CalendarClock aria-hidden="true" />}
              label={t("agentSettings.links.routines")}
              value={t("agentSettings.links.routinesCount", { count: draft.routines.count })}
              onClick={() =>
                setDraft((state) => {
                  state.routines.open = true;
                })
              }
            />
            <Show when={props.localHost}>
              <SettingsLinkRow
                icon={<ListChecks aria-hidden="true" />}
                label={t("mission.title")}
                value={t("mission.linkCount", { count: missions.missions().length })}
                onClick={() => setMissionsOpenFor(props.agent.id)}
              />
            </Show>
            <Show when={props.onOpenUsage}>
              <SettingsLinkRow
                icon={<Gauge aria-hidden="true" />}
                label={t("agentSettings.links.usage")}
                onClick={(trigger) => props.onOpenUsage?.(trigger)}
              />
            </Show>
            <Show when={props.onOpenApps}>
              <SettingsLinkRow
                icon={<Blocks aria-hidden="true" />}
                label={t("agentSettings.links.apps")}
                value={t("agentSettings.links.appsScope")}
                onClick={() => props.onOpenApps?.()}
              />
            </Show>
          </SettingsLinkGroup>
        </>
      }
    >
      <Show when={draft.instructions.open && props.instructionsFile ? props.agent.id : null} keyed>
        <Show when={props.instructionsFile}>
          {(calls) => (
            <AgentInstructionsView
              agentId={props.agent.id}
              folder={props.agent.workspacePath}
              working={props.working}
              calls={calls()}
              drafts={instructionsDraftCalls}
              registerLeaveGuard={registerDetailGuard}
              onBack={() =>
                setDraft((state) => {
                  state.instructions.open = false;
                })
              }
              onClose={props.onClose}
            />
          )}
        </Show>
      </Show>
      <Show when={draft.linuxComputer.open && props.localHost ? props.agent.id : null} keyed>
        <AgentLinuxComputerView
          agentId={props.agent.id}
          agentName={props.agent.name}
          onBack={() =>
            setDraft((state) => {
              state.linuxComputer.open = false;
            })
          }
          onClose={props.onClose}
        />
      </Show>
      <Show when={draft.files.open && props.files}>
        {(files) => (
          <AgentFilesSettings
            {...files()}
            agentName={props.agent.name}
            storage={storage}
            onBack={() =>
              setDraft((state) => {
                state.files.open = false;
              })
            }
            onClose={props.onClose}
          />
        )}
      </Show>
      <Show when={missionsOpen() ? props.agent.id : null} keyed>
        <AgentMissionsView
          store={missions}
          serverId={draftServerId()}
          agentId={props.agent.id}
          onBack={() => setMissionsOpenFor(null)}
          onClose={props.onClose}
          registerLeaveGuard={registerDetailGuard}
        />
      </Show>
      <Show when={draft.routines.open ? props.agent.id : null} keyed>
        <div class="agent-routines-overlay">
          <AgentRoutinesSettings
            port={routinesPort()}
            serverId={draftServerId()}
            onCountChange={(count) =>
              setDraft((state) => {
                state.routines.count = count;
              })
            }
            onBack={() =>
              setDraft((state) => {
                state.routines.open = false;
              })
            }
            onClose={props.onClose}
            registerLeaveGuard={registerDetailGuard}
            selectionRequest={props.routineSelectionRequest}
            onSelectionRequestHandled={props.onRoutineSelectionRequestHandled}
            onOpenRun={props.onOpenRoutineRun}
            onOpenThread={props.onOpenRoutineThread}
            agentName={props.agent.name}
          />
        </div>
      </Show>
      <Show when={props.tablesVisible !== false}>
        <SharedTablesModal
          agents={props.agents ?? []}
          open={draft.tables.open}
          onOpenChange={(open) =>
            setDraft((state) => {
              state.tables.open = open;
            })
          }
          onCountChange={(count) =>
            setDraft((state) => {
              state.tables.count = count;
            })
          }
        />
      </Show>
      <AgentMemoriesSettings
        port={memoriesPort()}
        open={draft.memories.open}
        onBack={() =>
          setDraft((state) => {
            state.memories.open = false;
          })
        }
        onClose={props.onClose}
        onCountChange={(count) =>
          setDraft((state) => {
            state.memories.count = count;
          })
        }
      />
      <Show when={skillsMode() !== "hidden"}>
        <AgentSkillsModal
          selectionRequest={props.skillSelectionRequest}
          agentId={props.agent.id}
          agentName={props.agent.name}
          agentProvider={props.agent.provider}
          open={draft.skills.open}
          skillsMode={skillsMode()}
          serverId={props.skillsServerId}
          onCreateSkill={props.onCreateSkill}
          onTrySkill={props.onTrySkill}
          previewWorkspaceFile={props.previewWorkspaceFile}
          onAddFromMarketplace={
            props.onAddFromMarketplace
              ? (agentId) => {
                  setDraft((state) => {
                    state.skills.reopenAfterMarketplace = true;
                    state.skills.open = false;
                  });
                  props.onAddFromMarketplace?.(agentId);
                }
              : undefined
          }
          onOpenChange={(open) => {
            setDraft((state) => {
              state.skills.open = open;
            });
            if (!open) props.onSkillsClosed?.();
          }}
          onCountChange={(count) =>
            setDraft((state) => {
              state.skills.count = count;
            })
          }
        />
      </Show>
    </SharedAgentSettingsPanel>
  );
}
