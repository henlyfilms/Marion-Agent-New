import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type {
  ClientAgentSummary,
  GithubSkillSource,
  InstalledSkill,
  MacAutomationResult,
  MacAutomationTarget,
  MarketplaceSkillDetail,
  McpServerAccess,
  McpServerConfig,
  McpSignInAppState,
  McpSignInState,
  SaveMcpSignInAppInput,
} from "@marion/contracts/ipc";
import {
  assignedSkillCount,
  DEFAULT_MCP_SERVER_ACCESS,
  githubSkillDetail,
  isOtherGithubCommit,
  isRemovableSkill,
  isSkillEnabled,
  LOCAL_SERVER_ID,
  mcpConfigErrors,
} from "@marion/contracts/ipc";
import {
  mcpAccountFragment,
  mcpAccountUrl,
  sameSignInAddress,
  withOwnMcpAccount,
} from "@marion/contracts/mcp-accounts";
import { type McpConnectFlow, mcpFlowFields, savedKeyFlow } from "@marion/contracts/mcp-connect-flows";
import { TOAST_DURATION, toast } from "@marion/ui";
import { connectorSummary } from "@marion/ui/features/connectors/ConnectorDetailPanel";
import { CONNECTOR_LISTINGS } from "@marion/ui/features/connectors/connector-catalog";
import { isConnectorId } from "@marion/ui/features/connectors/connectors";
import { safeBrowserUrl } from "@marion/ui/features/conversation/RichMessageText";
import type {
  GithubSkillRead,
  MarketplaceApp,
  MarketplaceAppConnection,
  MarketplaceAppStatus,
  MarketplaceAppsBlock,
  MarketplaceMacAutomation,
  MarketplaceMcpAccess,
  MarketplaceModel,
  MarketplaceServerSlots,
  MarketplaceSkillChange,
  MarketplaceSkillRef,
  SkillRead,
} from "@marion/ui/features/marketplace/marketplace-model";
import { pluginNeedsMac } from "@marion/ui/features/marketplace/marketplace-model";
import { serverAddress } from "@marion/ui/features/marketplace/marketplace-view";
import type { McpConnectSubject } from "@marion/ui/features/settings/McpConnectShell";
import {
  currentPluginAppConfig,
  isPluginAppConfig,
  type MarketplacePluginApp,
  type MarketplacePluginDetail,
  type MarketplacePluginPrompt,
} from "@marion/ui/features/settings/marketplace-plugins";
import type { PluginUninstallPlan } from "@marion/ui/features/settings/PluginUninstallDialog";
import { currentText, useText } from "@marion/ui/text";
import { errorReference } from "@marion/user-errors";
import { createEffect, createMemo, createSignal, createStore, onCleanup, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import type { AgentSkillCalls } from "../../skills-port";
import { createUniversalSkillIds } from "../../universal-skills";
import type { ConnectorRegistry } from "../connectors/connector-registry";
import { explainedAutomationTargets, permissionGate } from "../permissions/permission-gate";
import type { McpServerSignIn, McpServerTools } from "../servers/mcp-server-tools";
import { mcpSignInRecord } from "../servers/mcp-servers";
import { desktopMarketplaceCalls, type MarketplaceCalls } from "./marketplace-calls";
import { createPluginAppConfig } from "./marketplace-plugin-catalog";
import { localizedPlugin } from "./marketplace-plugin-text";
import { marketplaceErrorMessage } from "./marketplace-shared";
import {
  cancelRemoval,
  type HeldRemoval,
  heldChangeSettled,
  holdRemoval,
  onHeldChangeSettled,
  releaseRemoval,
  removalHeld,
  removalWaits,
} from "./marketplace-skill-removals";

export type MarketplaceAgentRow = Pick<
  ClientAgentSummary,
  "id" | "name" | "title" | "avatarSeed" | "avatarHue" | "avatarUrl"
>;

export interface MarketplaceControllerProps {
  open: boolean;
  agents: readonly MarketplaceAgentRow[];
  activeAgentId: string;
  onOpenChange: (open: boolean) => void;
  onTrySkill?: ((agentId: string, skill: MarketplaceSkillDetail) => void) | undefined;
  onCreateSkill?: ((agentId: string) => void) | undefined;
  plugins?: readonly MarketplacePluginDetail[] | undefined;
  pluginServerId?: string | undefined;
  pluginsBlocked?: MarketplaceAppsBlock | undefined;
  pluginAccounts?: boolean | undefined;
  pluginAccess?: boolean | undefined;
  hostServerId?: string | undefined;
  githubSkills?: boolean | undefined;
  onRunPluginPrompt?: ((agentId: string, prompt: MarketplacePluginPrompt) => void) | undefined;
  connectors?: ConnectorRegistry | undefined;
  calls?: MarketplaceCalls | undefined;
  macOS?: boolean | undefined;
  macAppsUnavailable?: boolean | undefined;
  pluginSignInApp?: boolean | undefined;
  mcpToolRuntimeNote?: string | null | undefined;
  mcpSignInRequest?: string | null | undefined;
  onMcpSignInRequestHandled?: (() => void) | undefined;
  onMcpSignIns?: ((serverId: string, states: Readonly<Record<string, McpSignInState>>) => void) | undefined;
}

export interface PendingConnect {
  subject: McpConnectSubject;
  flows: readonly [McpConnectFlow, ...McpConnectFlow[]];
  settle: (config: McpServerConfig | null) => void;
}

export interface PendingSkillConfirm {
  kind: "replace" | "remove";
  agents: string;
  settle: (confirmed: boolean) => void;
}

export interface PendingServerReplace {
  server: string;
  app: string;
  settle: (confirmed: boolean) => void;
}

interface ChangeRemoval {
  agentId: string;
  modified: boolean;
  removal: HeldRemoval;
}

function takesUpdate(skill: InstalledSkill): boolean {
  return (
    skill.state === "update-available" ||
    skill.state === "installed" ||
    (skill.state === "modified" && skill.availableVersion > skill.installedVersion)
  );
}

const MAC_AUTOMATION_APP_NAME = {
  calendar: "marketplace.app.automation.app.calendar",
  contacts: "marketplace.app.automation.app.contacts",
  mail: "marketplace.app.automation.app.mail",
  notes: "marketplace.app.automation.app.notes",
  reminders: "marketplace.app.automation.app.reminders",
  messages: "marketplace.app.automation.app.messages",
  safari: "marketplace.app.automation.app.safari",
} as const satisfies Record<MacAutomationTarget, string>;

const GITHUB_READ_KEPT_MS = 5 * 60_000;

export function createMarketplaceController(
  props: MarketplaceControllerProps,
  serverSlots?: (tools: McpServerTools) => MarketplaceServerSlots,
) {
  const { t, format, sourceText } = useText();
  const calls = () => props.calls ?? desktopMarketplaceCalls();
  const skillCalls = () => calls().agentSkills(props.hostServerId);
  const agents = createMemo(() => props.agents);
  const activeAgentId = createMemo(() => props.activeAgentId);
  const hostServerId = createMemo(() => props.hostServerId);
  const mcpSignInRequest = createMemo(() => props.mcpSignInRequest ?? null);

  const [error, setErrorText] = createSignal<string | null>(null);
  const universalSkillIds = createUniversalSkillIds();
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  const setError = (message: string | null, cause?: unknown) => {
    setErrorText(message);
    setErrorCode(cause === undefined ? null : errorReference(cause));
  };
  const [notice, setNotice] = createSignal("");
  const [busy, setBusy] = createStore<Record<string, true>>({});
  const mark = (key: string, on: boolean) =>
    setBusy((draft) => {
      if (on) draft[key] = true;
      else delete draft[key];
    });
  async function run<T>(work: () => Promise<T>): Promise<T | undefined> {
    setError(null);
    try {
      return await work();
    } catch (cause) {
      setError(marketplaceErrorMessage(cause), cause);
      return undefined;
    }
  }

  const [skills, setSkills] = createStore<{
    read: Record<string, SkillRead>;
    installed: Record<string, InstalledSkill[]>;
  }>({ read: {}, installed: {} });
  const skillReads = new Map<string, number>();
  const storedSkill = (agentId: string, skillId: string) =>
    skills.installed[agentId]?.find((skill) => skill.skillId === skillId);
  const installedSkill = (agentId: string, skillId: string) =>
    removalHeld(hostServerId(), agentId, skillId) ? undefined : storedSkill(agentId, skillId);
  const installedSkills = (agentId: string): readonly InstalledSkill[] =>
    (skills.installed[agentId] ?? []).filter((skill) => !removalHeld(hostServerId(), agentId, skill.skillId));
  const agentName = (agentId: string) =>
    agents().find((agent) => agent.id === agentId)?.name ?? t("marketplace.thisAgent");

  async function readInstalled(agentId: string) {
    const request = (skillReads.get(agentId) ?? 0) + 1;
    skillReads.set(agentId, request);
    setSkills((draft) => {
      draft.read[agentId] = "loading";
    });
    try {
      const list = await skillCalls().listInstalled(agentId);
      if (skillReads.get(agentId) !== request) return;
      setSkills((draft) => {
        draft.installed[agentId] = list;
        draft.read[agentId] = "loaded";
      });
    } catch (cause) {
      if (skillReads.get(agentId) !== request) return;
      setSkills((draft) => {
        draft.read[agentId] = "failed";
      });
      setError(marketplaceErrorMessage(cause), cause);
    }
  }

  function readSkills() {
    untrack(() => {
      for (const agent of agents()) {
        const state = skills.read[agent.id] ?? "idle";
        if (state === "idle" || state === "failed") void readInstalled(agent.id);
      }
    });
  }

  let skillHost = untrack(() => props.hostServerId);
  createEffect(
    () => [props.open, props.hostServerId, skillCalls()] as const,
    ([open, host, current]) => {
      if (host !== skillHost) {
        skillHost = host;
        for (const agentId of skillReads.keys()) skillReads.set(agentId, (skillReads.get(agentId) ?? 0) + 1);
        setSkills((draft) => {
          draft.read = {};
          draft.installed = {};
        });
      }
      if (!open || !current.onChanged) return;
      return current.onChanged((agentId) => {
        if ((skills.read[agentId] ?? "idle") !== "idle") void readInstalled(agentId);
      });
    },
  );

  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  onCleanup(
    onHeldChangeSettled((settled) => {
      if (settled.host !== skillHost) return;
      if (settled.removed)
        setSkills((draft) => {
          const list = draft.installed[settled.agentId];
          if (list) draft.installed[settled.agentId] = list.filter((item) => item.skillId !== settled.skillId);
        });
      if ((skills.read[settled.agentId] ?? "idle") !== "idle") void readInstalled(settled.agentId);
    }),
  );

  const [settling, setSettling] = createStore<Record<string, number>>({});
  const countSettling = (skillId: string, step: 1 | -1) =>
    setSettling((draft) => {
      const count = (draft[skillId] ?? 0) + step;
      if (count > 0) draft[skillId] = count;
      else delete draft[skillId];
    });
  const skillBusy = (skillId: string) => Boolean(busy[`skill:${skillId}`]) || (settling[skillId] ?? 0) > 0;

  const [skillConfirm, setSkillConfirm] = createSignal<PendingSkillConfirm | null>(null);
  function confirmSkill(kind: PendingSkillConfirm["kind"], agentNames: readonly string[]): Promise<boolean> {
    untrack(skillConfirm)?.settle(false);
    return new Promise((resolve) => {
      setSkillConfirm({
        kind,
        agents: format.list(agentNames),
        settle: (confirmed) => {
          setSkillConfirm(null);
          resolve(confirmed);
        },
      });
    });
  }

  const [serverReplace, setServerReplace] = createSignal<PendingServerReplace | null>(null);
  function confirmServerReplace(server: string, app: string): Promise<boolean> {
    untrack(serverReplace)?.settle(false);
    return new Promise((resolve) => {
      setServerReplace({
        server,
        app,
        settle: (confirmed) => {
          setServerReplace(null);
          resolve(confirmed);
        },
      });
    });
  }

  function skillFailure(name: string, failed: readonly string[], reasons: ReadonlySet<string>, asked: number) {
    const reason = [...reasons].join(" ");
    const text = currentText();
    return failed.length === 1 && asked === 1
      ? reason
      : text.t("marketplace.error.skillPartial", { name, agents: text.format.list(failed), reason });
  }
  function reportSkillFailure(message: string, cause: unknown) {
    if (alive) setError(message, cause);
    else actionToast.error(message);
  }

  function changeText(name: string, added: number, removed: number): string {
    const { t: text } = currentText();
    if (removed === 0) return text("marketplace.notice.skillInstalled", { name, count: added });
    if (added === 0) return text("marketplace.notice.skillRemoved", { name, count: removed });
    return text("skill.marketplace.changed", { name, count: added + removed });
  }

  async function changeSkill(skill: MarketplaceSkillRef, change: MarketplaceSkillChange) {
    const key = `skill:${skill.id}`;
    if (skillBusy(skill.id)) return;
    const host = untrack(() => props.hostServerId);
    const names = new Map(agents().map((agent) => [agent.id, agent.name]));
    const nameOf = (agentId: string) => names.get(agentId) ?? t("marketplace.thisAgent");
    const removeIds = [...new Set(change.remove)].filter((agentId) => names.has(agentId));
    const addIds = [...new Set(change.add)].filter((agentId) => names.has(agentId) && !removeIds.includes(agentId));
    const failed: string[] = [];
    const reasons = new Set<string>();
    let lastCause: unknown;
    const restores = addIds.filter((agentId) => removalHeld(host, agentId, skill.id));
    const installs: string[] = [];
    for (const agentId of addIds) {
      if (restores.includes(agentId) || storedSkill(agentId, skill.id)) continue;
      const list = skills.installed[agentId] ?? [];
      const replaces = list.some((item) => isOtherGithubCommit(skill.id, item.skillId));
      if (!replaces && skills.read[agentId] === "loaded" && assignedSkillCount(list) >= INPUT_LIMITS.agentSkills) {
        failed.push(nameOf(agentId));
        reasons.add(t("skill.marketplace.limitReason", { limit: INPUT_LIMITS.agentSkills }));
      } else installs.push(agentId);
    }
    const removes: Omit<ChangeRemoval, "removal">[] = [];
    for (const agentId of removeIds) {
      const copy = installedSkill(agentId, skill.id);
      if (!copy) continue;
      if (isRemovableSkill(copy)) removes.push({ agentId, modified: copy.state === "modified" });
      else {
        failed.push(nameOf(agentId));
        reasons.add(t("skill.marketplace.cannotRemove"));
      }
    }
    const asked = restores.length + installs.length + removes.length + failed.length;
    if (asked === 0) return;
    mark(key, true);
    setError(null);
    const modified = removes.filter((entry) => entry.modified).map((entry) => nameOf(entry.agentId));
    if (modified.length > 0 && !(await confirmSkill("remove", modified))) {
      mark(key, false);
      return;
    }
    for (const agentId of restores) cancelRemoval(host, agentId, skill.id);
    const held: ChangeRemoval[] = removes.map((entry) => ({
      ...entry,
      removal: holdRemoval(host, entry.agentId, skill.id),
    }));
    const hostCalls = skillCalls();
    const added: string[] = [];
    for (const agentId of installs) {
      try {
        await hostCalls.install({ agentId, skillId: skill.id, replaceModified: false });
        added.push(agentId);
      } catch (cause) {
        failed.push(nameOf(agentId));
        reasons.add(marketplaceErrorMessage(cause));
        lastCause = cause;
      }
    }
    if (alive && host === skillHost) {
      for (const agentId of added) await readInstalled(agentId);
    }
    mark(key, false);
    const changed = restores.length + added.length + held.length;
    if (changed > 0) setNotice(changeText(skill.name, restores.length + added.length, held.length));
    if (failed.length > 0) setError(skillFailure(skill.name, failed, reasons, asked), lastCause);
    if (added.length + held.length > 0) holdChange(skill, host, hostCalls, added, held, nameOf);
  }

  function holdChange(
    skill: MarketplaceSkillRef,
    host: string | undefined,
    hostCalls: AgentSkillCalls,
    added: readonly string[],
    held: readonly ChangeRemoval[],
    nameOf: (agentId: string) => string,
  ) {
    const toastId = `marketplace-skill-change-${crypto.randomUUID()}`;
    let settled = false;
    const end = () => {
      if (settled) return false;
      settled = true;
      queueMicrotask(() => toast.dismiss(toastId));
      return true;
    };
    async function removeFrom(
      entries: readonly { agentId: string; modified: boolean }[],
      afterEach: (agentId: string, removed: boolean) => void,
    ) {
      const failed: string[] = [];
      const reasons = new Set<string>();
      let lastCause: unknown;
      const counted = alive;
      if (counted) countSettling(skill.id, 1);
      for (const entry of entries) {
        let removed = false;
        try {
          await hostCalls.uninstall({
            agentId: entry.agentId,
            skillId: skill.id,
            ...(entry.modified ? { removeModified: true } : {}),
          });
          removed = true;
        } catch (cause) {
          failed.push(nameOf(entry.agentId));
          reasons.add(marketplaceErrorMessage(cause));
          lastCause = cause;
        }
        heldChangeSettled({ host, agentId: entry.agentId, skillId: skill.id, removed });
        afterEach(entry.agentId, removed);
      }
      if (counted) countSettling(skill.id, -1);
      if (failed.length > 0) reportSkillFailure(skillFailure(skill.name, failed, reasons, entries.length), lastCause);
      return failed.length === 0;
    }
    async function commit() {
      if (!end()) return;
      const waiting = held.filter((entry) => removalWaits(entry.removal));
      await removeFrom(waiting, (agentId) => {
        const entry = waiting.find((item) => item.agentId === agentId);
        if (entry) releaseRemoval(entry.removal);
      });
    }
    async function undo() {
      if (!end()) return;
      for (const entry of held) releaseRemoval(entry.removal);
      const done = await removeFrom(
        added.map((agentId) => ({ agentId, modified: false })),
        () => undefined,
      );
      if (done && alive) setNotice(currentText().t("skill.marketplace.undone", { name: skill.name }));
    }
    const text = currentText();
    toast(changeText(skill.name, added.length, held.length), {
      id: toastId,
      duration: TOAST_DURATION,
      action: { label: text.t("conversation.threads.deleteUndo.action"), onClick: () => void undo() },
      onAutoClose: () => void commit(),
      onDismiss: () => void commit(),
    });
  }

  async function updateSkill(skill: MarketplaceSkillRef, agentIds: readonly string[]) {
    const key = `skill:${skill.id}`;
    if (skillBusy(skill.id)) return;
    const targets = [...new Set(agentIds)].flatMap((agentId) => {
      const copy = installedSkill(agentId, skill.id);
      return copy && takesUpdate(copy) ? [{ agentId, modified: copy.state === "modified" }] : [];
    });
    if (targets.length === 0) return;
    mark(key, true);
    setError(null);
    const modified = targets.filter((entry) => entry.modified).map((entry) => agentName(entry.agentId));
    if (modified.length > 0 && !(await confirmSkill("replace", modified))) {
      mark(key, false);
      return;
    }
    const failed: string[] = [];
    const reasons = new Set<string>();
    let lastCause: unknown;
    for (const { agentId, modified: replaceModified } of targets) {
      try {
        await skillCalls().install({ agentId, skillId: skill.id, replaceModified });
      } catch (cause) {
        failed.push(agentName(agentId));
        reasons.add(marketplaceErrorMessage(cause));
        lastCause = cause;
      }
      await readInstalled(agentId);
    }
    mark(key, false);
    const changed = targets.length - failed.length;
    if (changed > 0) setNotice(t("skill.marketplace.updated", { name: skill.name, count: changed }));
    if (failed.length > 0) setError(skillFailure(skill.name, failed, reasons, targets.length), lastCause);
  }

  async function setSkillEnabled(agentId: string, skillId: string, on: boolean) {
    const key = `skill:${skillId}`;
    const copy = installedSkill(agentId, skillId);
    if (!copy || isSkillEnabled(copy) === on || skillBusy(skillId)) return;
    mark(key, true);
    setError(null);
    try {
      const next = await skillCalls().setEnabled({ agentId, skillId, enabled: on });
      setSkills((draft) => {
        const list = draft.installed[agentId];
        if (list) draft.installed[agentId] = list.map((item) => (item.skillId === skillId ? next : item));
      });
    } catch (cause) {
      setError(marketplaceErrorMessage(cause), cause);
    }
    mark(key, false);
  }

  const githubDetails = new Map<string, MarketplaceSkillDetail>();
  const githubReads = new Map<string, { at: number; source: GithubSkillSource }>();

  async function readGithubSkills(link: string): Promise<GithubSkillRead> {
    const read = skillCalls().readGithub;
    if (!read) return { status: "failed", message: t("error.skill.githubHostTooOld") };
    const key = `${untrack(() => props.hostServerId) ?? ""}\n${link}`;
    const kept = githubReads.get(key);
    if (kept && Date.now() - kept.at < GITHUB_READ_KEPT_MS) return { status: "found", source: kept.source };
    try {
      const source: GithubSkillSource = await read(link);
      for (const skill of source.skills) githubDetails.set(skill.id, githubSkillDetail(source, skill));
      githubReads.set(key, { at: Date.now(), source });
      return { status: "found", source };
    } catch (cause) {
      return { status: "failed", message: marketplaceErrorMessage(cause) };
    }
  }

  async function loadSkill(id: string) {
    const value = githubDetails.get(id) ?? (await run(() => calls().skills.get(id)));
    return value;
  }

  const [servers, setServers] = createSignal<readonly McpServerConfig[]>([]);
  const heldApps = (app: MarketplacePluginApp) => {
    const rows = servers().filter((held) => isPluginAppConfig(held, app));
    return [
      ...rows.filter((row) => mcpAccountFragment(row.url) === null),
      ...rows.filter((row) => mcpAccountFragment(row.url) !== null),
    ];
  };
  const heldApp = (app: MarketplacePluginApp): McpServerConfig | undefined => heldApps(app)[0];
  const otherRowNamed = (app: MarketplacePluginApp): McpServerConfig | undefined =>
    heldApp(app) ? undefined : servers().find((row) => row.name === app.server.name);
  const [signIns, setSignIns] = createSignal<Readonly<Record<string, McpSignInState>>>({});
  const accountsOffered = (app: MarketplacePluginApp) => {
    const flow = app.server.auth?.[0];
    return (
      props.pluginAccounts === true &&
      app.server.transport === "http" &&
      flow?.kind === "link" &&
      !mcpFlowFields(flow).some((field) => field.url)
    );
  };
  const accountName = (app: MarketplacePluginApp, row: McpServerConfig) =>
    row.name === app.server.name ? app.name : row.name;
  function appConnection(app: MarketplacePluginApp): MarketplaceAppConnection {
    const rows = heldApps(app);
    const accounts = rows.map((row) => ({
      id: row.id,
      name: accountName(app, row),
      signInNeeded: signIns()[row.id]?.needsSignIn === true,
      signedIn: signIns()[row.id]?.signedIn ?? true,
      renamable: mcpAccountFragment(row.url) !== null,
    }));
    return {
      held: accounts.length > 0,
      signInNeeded: accounts.some((account) => account.signInNeeded),
      accounts,
      multipleAccounts: accounts.length > 0 && accountsOffered(app),
      keySaved: rows[0] !== undefined && savedKeyFlow(app.server.auth, rows[0]) !== null,
      paused: rows.length > 0 && rows.every((row) => !row.enabled),
    };
  }
  const pluginAgentId = () => activeAgentId() || agents()[0]?.id || "";
  const pluginSkillHeld = (skillId: string) => Boolean(installedSkill(pluginAgentId(), skillId));
  function pluginStatus(plugin: MarketplacePluginDetail): MarketplaceAppStatus {
    if (plugin.apps.some((app) => appConnection(app).signInNeeded || appConnection(app).paused)) return "attention";
    const parts = [
      ...plugin.apps.map((app) => Boolean(heldApp(app))),
      ...plugin.skills.map((skill) => pluginSkillHeld(skill.id)),
    ];
    if (parts.length > 0 && parts.every(Boolean)) return "connected";
    return parts.some(Boolean) ? "attention" : "idle";
  }

  const localPlugins = createMemo(() => (props.plugins ?? []).map((plugin) => localizedPlugin(plugin, t)));

  const connector = (id: string) => {
    if (!isConnectorId(id)) return undefined;
    const entry = props.connectors?.get(id);
    return entry?.access === "available" ? entry.controller : undefined;
  };

  const apps = createMemo((): MarketplaceApp[] => {
    const plugins = localPlugins();
    return [
      ...(props.connectors?.available() ?? []).map((controller): MarketplaceApp => {
        const listing = CONNECTOR_LISTINGS[controller.id];
        const { status } = connectorSummary(controller.detail, t);
        return {
          kind: "connector",
          id: controller.id,
          connector: controller.id,
          name: t(listing.title),
          tagline: t(listing.tagline),
          category: listing.category,
          status: status === "unavailable" ? "idle" : status,
        };
      }),
      ...plugins.map(
        (plugin): MarketplaceApp => ({
          kind: "plugin",
          id: plugin.slug,
          name: plugin.name,
          tagline: plugin.tagline,
          category: plugin.category,
          status: pluginStatus(plugin),
          plugin,
          connections: Object.fromEntries(plugin.apps.map((app) => [app.id, appConnection(app)])),
        }),
      ),
      ...servers()
        .filter((server) => !plugins.some((plugin) => plugin.apps.some((app) => isPluginAppConfig(server, app))))
        .map(
          (server): MarketplaceApp => ({
            kind: "custom",
            id: `custom:${server.id}`,
            name: server.name,
            tagline: serverAddress(server),
            status: server.enabled ? "connected" : "idle",
            server,
          }),
        ),
    ];
  });

  let serversRead = 0;
  let signInsRead = 0;
  const [serversReadFor, setServersReadFor] = createSignal<string | null>(null);
  async function readServers(serverId: string) {
    const request = ++serversRead;
    const signInRequest = ++signInsRead;
    setServersReadFor(null);
    const [configs, states] = await Promise.all([
      run(() => calls().mcp.listMcpServers(serverId)),
      listSignIns(serverId),
    ]);
    if (!configs || request !== serversRead) return;
    setServers(configs);
    if (signInRequest === signInsRead) setSignIns(states);
    setServersReadFor(serverId);
  }
  function listSignIns(serverId: string): Promise<Record<string, McpSignInState>> {
    return calls()
      .mcp.listMcpSignIns(serverId)
      .then(mcpSignInRecord, () => ({}));
  }
  async function readSignIns(serverId: string) {
    const request = ++signInsRead;
    const states = await listSignIns(serverId);
    if (request === signInsRead && props.pluginServerId === serverId) setSignIns(states);
  }
  const appStatesRead = () => {
    if (props.pluginServerId && serversReadFor() !== props.pluginServerId) return false;
    const agentId = pluginAgentId();
    if (!agentId || !props.plugins?.some((plugin) => plugin.skills.length > 0)) return true;
    return skills.read[agentId] === "loaded";
  };
  createEffect(
    () => (props.open ? props.pluginServerId : undefined),
    (serverId) => {
      if (serverId) void readServers(serverId);
    },
  );
  createEffect(
    () => (props.open && props.plugins?.some((plugin) => plugin.skills.length > 0) ? pluginAgentId() : ""),
    (agentId) => {
      if (agentId && !untrack(() => skills.read[agentId])) void readInstalled(agentId);
    },
  );

  const [accessServers, setAccessServers] = createSignal<Record<string, McpServerAccess> | null>(null);
  const [accessRoles, setAccessRoles] = createSignal<readonly { id: string; name: string }[]>([]);
  const [accessBusy, setAccessBusy] = createSignal(false);
  let accessRead = 0;
  let accessRevision = 0;
  async function readAccess(serverId: string, keep = false) {
    const access = calls().mcpAccess;
    const request = ++accessRead;
    if (!keep) setAccessServers(null);
    if (!access) return;
    const roles = access.roles(serverId).catch(() => []);
    const answer = await Promise.all([access.get(serverId), roles]).catch(() => undefined);
    if (request !== accessRead) return;
    if (!answer) {
      setAccessServers(null);
      return;
    }
    accessRevision = answer[0].revision;
    setAccessRoles(answer[1]);
    setAccessServers(answer[0].servers ?? null);
  }
  createEffect(
    () => (props.open && props.pluginAccess ? props.pluginServerId : undefined),
    (serverId) => {
      if (serverId) void readAccess(serverId);
      else {
        accessRead += 1;
        setAccessServers(null);
      }
    },
  );
  const mcpAccess: MarketplaceMcpAccess = {
    entry: (mcpServerId) => accessServers()?.[mcpServerId] ?? DEFAULT_MCP_SERVER_ACCESS,
    roles: accessRoles,
    busy: accessBusy,
    set: async (changes) => {
      const serverId = props.pluginServerId;
      const access = calls().mcpAccess;
      if (!serverId || !access) return false;
      setAccessBusy(true);
      let saved = true;
      const read = accessRead;
      let revision = accessRevision;
      for (const change of changes) {
        const answer = await run(() => access.set({ ...change, revision }, serverId));
        if (!answer) {
          saved = false;
          break;
        }
        revision = answer.revision;
        if (read !== accessRead) continue;
        accessRevision = revision;
        setAccessServers(answer.servers ?? null);
      }
      if (!saved && read === accessRead && props.pluginServerId === serverId) await readAccess(serverId, true);
      setAccessBusy(false);
      return saved;
    },
  };

  const [connecting, setConnecting] = createSignal<PendingConnect | null>(null);
  const [uninstalling, setUninstalling] = createSignal<MarketplacePluginDetail | null>(null);

  function connectStep(
    app: MarketplacePluginApp,
    config: McpServerConfig,
    row: McpServerConfig = config,
  ): Promise<McpServerConfig | null> {
    const here = flowsHere(app);
    const saved = savedKeyFlow(here, row);
    const [first, ...rest] = saved ? [saved, ...here.filter((flow) => flow !== saved)] : here;
    if (!first) return startedApp(app, config);
    return new Promise((resolve) => {
      setConnecting({
        subject: { name: app.name, iconUrl: app.iconUrl, config },
        flows: [first, ...rest],
        settle: (answer) => {
          if (answer === null) cancelSignIn();
          setConnecting(null);
          resolve(answer);
        },
      });
    });
  }

  async function testPluginApp(config: McpServerConfig) {
    const serverId = props.pluginServerId;
    if (!serverId) throw new Error(t("marketplace.error.connectNoServer"));
    return calls().mcp.testMcpServer({ config }, serverId);
  }

  async function startedApp(app: MarketplacePluginApp, config: McpServerConfig): Promise<McpServerConfig | null> {
    const result = await testPluginApp(config);
    if (!result.error) return config;
    setError(t("marketplace.error.appNotConnected", { name: app.name, reason: sourceText(result.error) }));
    return null;
  }

  let stopSignIn: (() => void) | undefined;
  let copySignIn: (() => Promise<void>) | undefined;
  let pasteSignIn: ((address: string) => Promise<void>) | undefined;

  async function signInPluginApp(config: McpServerConfig) {
    const serverId = props.pluginServerId;
    if (!serverId) throw new Error(t("marketplace.error.connectNoServer"));
    const { mcp } = calls();
    const signIn = mcp.signInMcpServer({ config }, serverId);
    const stop = () => void mcp.cancelMcpSignIn({ url: config.url }, serverId).catch(() => undefined);
    const copyLink = calls().copySignInLink;
    const copy = copyLink ? () => copyLink(config.url, serverId) : undefined;
    const pasteAddress = calls().pasteSignInAddress;
    const paste = pasteAddress ? (address: string) => pasteAddress(config.url, address, serverId) : undefined;
    stopSignIn = stop;
    copySignIn = copy;
    pasteSignIn = paste;
    return signIn.finally(() => {
      if (stopSignIn === stop) stopSignIn = undefined;
      if (copy && copySignIn === copy) copySignIn = undefined;
      if (paste && pasteSignIn === paste) pasteSignIn = undefined;
    });
  }

  const canCopySignInLink = () => calls().copySignInLink !== undefined && props.pluginServerId === LOCAL_SERVER_ID;

  async function copySignInLink(): Promise<void> {
    if (!copySignIn) throw new Error(t("error.mcp.relayEnded"));
    await copySignIn();
  }

  async function pasteSignInAddress(address: string): Promise<void> {
    if (!pasteSignIn) throw new Error(t("error.mcp.relayEnded"));
    await pasteSignIn(address);
  }

  function cancelSignIn(): void {
    const stop = stopSignIn;
    stopSignIn = undefined;
    stop?.();
  }

  function mcpServerId(): string {
    const serverId = props.pluginServerId;
    if (!serverId) throw new Error(t("marketplace.error.connectNoServer"));
    return serverId;
  }

  async function changeMcpServers(
    change: (serverId: string) => Promise<McpServerConfig[]>,
  ): Promise<McpServerConfig[]> {
    const serverId = mcpServerId();
    const next = await change(serverId);
    if (props.pluginServerId !== serverId) return next;
    serversRead += 1;
    setServers(next);
    setServersReadFor(serverId);
    void readSignIns(serverId);
    return next;
  }

  async function changeSignInApp(change: (serverId: string) => Promise<McpSignInAppState>) {
    const serverId = mcpServerId();
    const state = await change(serverId);
    await readSignIns(serverId);
    return state;
  }

  const mcpTools: McpServerTools = {
    servers,
    signIns,
    save: async (config) => {
      const next = await changeMcpServers((serverId) => calls().mcp.saveMcpServer({ config }, serverId));
      const saved = next.find((row) => (config.id ? row.id === config.id : row.name === config.name));
      if (!saved) throw new Error(t("mcp.panel.saveFailed"));
      return saved;
    },
    test: async (config) => {
      const serverId = mcpServerId();
      const result = await calls().mcp.testMcpServer({ config }, serverId);
      return result;
    },
    setEnabled: async (id, enabled) => {
      await changeMcpServers((serverId) => calls().mcp.setMcpServerEnabled({ mcpServerId: id, enabled }, serverId));
    },
    toolRuntimeNote: () => props.mcpToolRuntimeNote ?? null,
    signIn: () => {
      if (!props.pluginServerId) return undefined;
      return mcpSignIn;
    },
    signInRequest: mcpSignInRequest,
    endSignInRequest: () => props.onMcpSignInRequestHandled?.(),
  };

  const mcpSignIn: McpServerSignIn = {
    start: async (config) => {
      const serverId = mcpServerId();
      const result = await signInPluginApp(config);
      await readSignIns(serverId);
      return result;
    },
    cancel: (url) => calls().mcp.cancelMcpSignIn({ url }, mcpServerId()),
    signOut: async (id) => {
      const serverId = mcpServerId();
      const states = await calls().mcp.signOutMcpServer({ mcpServerId: id }, serverId);
      if (props.pluginServerId === serverId) {
        signInsRead += 1;
        setSignIns(mcpSignInRecord(states));
      }
    },
    get copyLink() {
      return canCopySignInLink() ? copySignInLink : undefined;
    },
    get pasteAddress() {
      return calls().pasteSignInAddress ? pasteSignInAddress : undefined;
    },
    get app() {
      const serverId = props.pluginServerId;
      if (!props.pluginSignInApp || !serverId) return undefined;
      const { mcp } = calls();
      return {
        load: (id: string) => mcp.mcpSignInApp({ mcpServerId: id }, serverId),
        save: (input: SaveMcpSignInAppInput) =>
          changeSignInApp((serverId) => calls().mcp.saveMcpSignInApp(input, serverId)),
        remove: (id: string) =>
          changeSignInApp((serverId) => calls().mcp.removeMcpSignInApp({ mcpServerId: id }, serverId)),
      };
    },
  };
  const serverSlotsBuilt = serverSlots?.(mcpTools);

  function mcpServerApp(id: string): string | null | undefined {
    if (!props.pluginServerId || serversReadFor() !== props.pluginServerId) return undefined;
    const holds = (app: MarketplaceApp) =>
      app.kind === "custom"
        ? app.server.id === id
        : app.kind === "plugin" && app.plugin.apps.some((entry) => heldApps(entry).some((row) => row.id === id));
    return apps().find(holds)?.id ?? null;
  }

  function signInPluginServer(id: string): void {
    for (const app of apps()) {
      if (app.kind !== "plugin") continue;
      const entry = app.plugin.apps.find((candidate) => heldApps(candidate).some((row) => row.id === id));
      if (entry) {
        void reconnectPluginApp(app.plugin, entry.id, id);
        return;
      }
    }
  }

  createEffect(
    () => {
      const serverId = serversReadFor();
      const report = props.onMcpSignIns;
      return serverId && report ? { serverId, states: signIns(), report } : null;
    },
    (read) => {
      read?.report(read.serverId, read.states);
    },
  );

  function flowsHere(app: MarketplacePluginApp): McpConnectFlow[] {
    return app.server.auth ?? [];
  }

  function canConnectHere(plugin: MarketplacePluginDetail, apps: readonly MarketplacePluginApp[]): boolean {
    if (pluginNeedsMac(props, { apps })) {
      setError(t("marketplace.app.blocked.mac", { name: plugin.name }));
      return false;
    }
    const hostOnly = apps.find((app) => (app.server.auth ?? []).length > 0 && flowsHere(app).length === 0);
    if (!hostOnly) return true;
    const key =
      hostOnly.server.auth?.[0]?.kind === "local"
        ? "marketplace.error.installLocalOnHost"
        : "marketplace.error.installOnHost";
    setError(t(key, { name: plugin.name }));
    return false;
  }

  function newAccountName(app: MarketplacePluginApp): string {
    const taken = new Set(servers().map((server) => server.name.toLocaleLowerCase()));
    let count = 2;
    while (taken.has(`${app.name} ${count}`.toLocaleLowerCase())) count += 1;
    return `${app.name} ${count}`;
  }

  async function undoSkills(agentId: string, skillIds: readonly string[]) {
    for (const skillId of skillIds)
      await skillCalls()
        .uninstall({ agentId, skillId })
        .catch(() => undefined);
  }

  async function installPlugin(plugin: MarketplacePluginDetail): Promise<boolean> {
    const serverId = props.pluginServerId;
    if (!serverId) {
      setError(t("marketplace.error.installNoServer"));
      return false;
    }
    const agentId = pluginAgentId();
    if (plugin.skills.length > 0 && !agentId) {
      setError(t("marketplace.error.installNoAgent"));
      return false;
    }
    if (!canConnectHere(plugin, plugin.apps)) return false;
    const key = `app:${plugin.slug}`;
    if (busy[key]) return false;
    mark(key, true);
    const installed = await run(async () => {
      const replacing = new Map<string, McpServerConfig>();
      for (const app of plugin.apps) {
        const other = otherRowNamed(app);
        if (!other) continue;
        if (!(await confirmServerReplace(other.name, app.name))) return false;
        replacing.set(app.id, other);
      }
      const addedSkills: string[] = [];
      try {
        for (const skill of plugin.skills) {
          const held = pluginSkillHeld(skill.id);
          await skillCalls().install({ agentId, skillId: skill.id, versionId: skill.versionId });
          if (!held) addedSkills.push(skill.id);
        }
        for (const app of plugin.apps) {
          const connection = appConnection(app);
          if (connection.paused && !connection.signInNeeded) {
            for (const row of heldApps(app))
              setServers(await calls().mcp.setMcpServerEnabled({ mcpServerId: row.id, enabled: true }, serverId));
            continue;
          }
          const replaced = replacing.get(app.id);
          const others = servers().filter((row) => row.id !== replaced?.id);
          const config = heldApp(app) ?? withOwnMcpAccount(createPluginAppConfig(app), others, crypto.randomUUID());
          const invalid = Object.values(mcpConfigErrors(config))[0];
          if (invalid) throw new Error(t("marketplace.error.appInvalid", { name: app.name, reason: invalid }));
          const connected = await connectStep(app, config);
          if (!connected) {
            await undoSkills(agentId, addedSkills);
            return false;
          }
          const sharesSignIn = replaced !== undefined && sameSignInAddress(replaced.url, connected.url);
          if (replaced && !sharesSignIn)
            setServers(await calls().mcp.removeMcpServer({ mcpServerId: replaced.id }, serverId));
          const saved = { ...connected, enabled: true, ...(replaced && sharesSignIn ? { id: replaced.id } : {}) };
          setServers(await calls().mcp.saveMcpServer({ config: saved }, serverId));
        }
      } catch (cause) {
        await undoSkills(agentId, addedSkills);
        throw cause;
      }
      return true;
    });
    if (installed !== false) {
    }
    if (installed && plugin.skills.length > 0) await readInstalled(agentId);
    if (installed) await readSignIns(serverId);
    mark(key, false);
    if (installed) setNotice(t("marketplace.notice.appConnected", { name: plugin.name }));
    if (installed && askAccessOnInstall()) await requestPluginAccess(plugin);
    return installed === true;
  }

  const [askAccessOnInstall, setAskAccessOnInstall] = createSignal(true);
  const requestMacAutomation = () => (props.macOS ? calls().macAutomation : undefined);

  async function requestPluginAccess(plugin: MarketplacePluginDetail) {
    const request = requestMacAutomation();
    const wanted = [...new Set(plugin.apps.flatMap((app) => app.macAutomation ?? []))];
    const key = `app:${plugin.slug}`;
    if (!request || wanted.length === 0) return;
    mark(key, true);
    const targets = await explainedAutomationTargets(permissionGate, wanted, plugin.name);
    if (targets.length === 0) {
      mark(key, false);
      return;
    }
    const results = await run(() => request(targets));
    mark(key, false);
    if (!results) return;
    const named = (status: MacAutomationResult["status"]) =>
      format.list(
        results.filter((result) => result.status === status).map((result) => t(MAC_AUTOMATION_APP_NAME[result.target])),
      );
    const denied = named("denied");
    const failed = named("failed");
    if (!denied && !failed) {
      setNotice(t("marketplace.app.automation.allowed"));
      return;
    }
    const sentences = [
      denied ? t("marketplace.app.automation.refused", { apps: denied }) : "",
      failed ? t("marketplace.app.automation.failed", { apps: failed }) : "",
    ];
    setError(sentences.filter(Boolean).join(" "));
  }

  const macAutomation: MarketplaceMacAutomation = {
    askOnInstall: askAccessOnInstall,
    setAskOnInstall: setAskAccessOnInstall,
    request: async (app) => {
      if (!busy[`app:${app.plugin.slug}`]) await requestPluginAccess(app.plugin);
    },
  };

  async function reconnectPluginApp(
    plugin: MarketplacePluginDetail,
    appId: string,
    accountId?: string | undefined,
  ): Promise<boolean> {
    const serverId = props.pluginServerId;
    if (!serverId) {
      setError(t("marketplace.error.connectNoServer"));
      return false;
    }
    const app = plugin.apps.find((candidate) => candidate.id === appId);
    const rows = app ? heldApps(app) : [];
    const refused = rows.find((candidate) => signIns()[candidate.id]?.needsSignIn) ?? rows[0];
    const row = accountId === undefined ? refused : rows.find((candidate) => candidate.id === accountId);
    if (!app || !row || !canConnectHere(plugin, [app])) return false;
    const key = `app:${plugin.slug}`;
    if (busy[key]) return false;
    mark(key, true);
    const saved = await run(async () => {
      const connected = await connectStep(app, currentPluginAppConfig(row, app), row);
      if (!connected) return false;
      setServers(await calls().mcp.saveMcpServer({ config: { ...connected, enabled: true } }, serverId));
      return true;
    });
    if (saved !== false) {
    }
    if (saved) await readSignIns(serverId);
    mark(key, false);
    if (saved) setNotice(t("marketplace.notice.appConnected", { name: app.name }));
    return saved === true;
  }

  async function addPluginAccount(plugin: MarketplacePluginDetail, app: MarketplacePluginApp): Promise<boolean> {
    const serverId = props.pluginServerId;
    if (!serverId) {
      setError(t("marketplace.error.connectNoServer"));
      return false;
    }
    if (!heldApp(app) || !accountsOffered(app) || !canConnectHere(plugin, [app])) return false;
    const key = `app:${plugin.slug}`;
    if (busy[key]) return false;
    mark(key, true);
    const base = createPluginAppConfig(app);
    const config = { ...base, name: newAccountName(app), url: mcpAccountUrl(base.url, crypto.randomUUID()) };
    const saved = await run(async () => {
      const connected = await connectStep(app, config);
      if (!connected) return false;
      setServers(await calls().mcp.saveMcpServer({ config: connected }, serverId));
      return true;
    });
    if (saved) await readSignIns(serverId);
    mark(key, false);
    if (saved) setNotice(t("marketplace.notice.appConnected", { name: config.name }));
    return saved === true;
  }

  async function renamePluginAccount(
    plugin: MarketplacePluginDetail,
    app: MarketplacePluginApp,
    accountId: string,
    name: string,
  ): Promise<boolean> {
    const serverId = props.pluginServerId;
    const row = heldApps(app).find((candidate) => candidate.id === accountId);
    const next = name.trim();
    if (!serverId || !row || mcpAccountFragment(row.url) === null) return false;
    if (next === row.name) return true;
    const key = `app:${plugin.slug}`;
    if (busy[key]) return false;
    mark(key, true);
    const saved = await run(() => calls().mcp.saveMcpServer({ config: { ...row, name: next } }, serverId));
    if (saved) setServers(saved);
    mark(key, false);
    return Boolean(saved);
  }

  async function removePluginAccount(
    plugin: MarketplacePluginDetail,
    app: MarketplacePluginApp,
    accountId: string,
  ): Promise<boolean> {
    const serverId = props.pluginServerId;
    const rows = heldApps(app);
    if (!serverId || rows.length < 2 || !rows.some((row) => row.id === accountId)) return false;
    const key = `app:${plugin.slug}`;
    if (busy[key]) return false;
    mark(key, true);
    const removed = await removeServer(accountId);
    if (removed) await readSignIns(serverId);
    mark(key, false);
    return removed;
  }

  function uninstallPlan(plugin: MarketplacePluginDetail): PluginUninstallPlan {
    return {
      pluginName: plugin.name,
      appNames: plugin.apps.flatMap((app) => heldApps(app).map((row) => row.name)),
      skillSlugs: plugin.skills.filter((skill) => pluginSkillHeld(skill.id)).map((skill) => skill.slug),
      agentName: agentName(pluginAgentId()),
    };
  }

  async function uninstallPlugin(plugin: MarketplacePluginDetail) {
    const serverId = props.pluginServerId;
    if (!serverId) {
      setError(t("marketplace.error.uninstallNoServer"));
      setUninstalling(null);
      return;
    }
    const agentId = pluginAgentId();
    const key = `app:${plugin.slug}`;
    mark(key, true);
    setError(null);
    const failures: string[] = [];
    let lastCause: unknown;
    for (const [app, config] of plugin.apps.flatMap((app) => heldApps(app).map((row) => [app, row] as const))) {
      try {
        setServers(await calls().mcp.removeMcpServer({ mcpServerId: config.id }, serverId));
      } catch (cause) {
        failures.push(`${accountName(app, config)}: ${marketplaceErrorMessage(cause)}`);
        lastCause = cause;
      }
    }
    if (agentId) {
      for (const skill of plugin.skills) {
        if (!pluginSkillHeld(skill.id)) continue;
        try {
          await skillCalls().uninstall({ agentId, skillId: skill.id });
        } catch (cause) {
          failures.push(`${skill.slug}: ${marketplaceErrorMessage(cause)}`);
          lastCause = cause;
        }
      }
    }
    setUninstalling(null);
    await readServers(serverId);
    if (agentId && plugin.skills.length > 0) await readInstalled(agentId);
    mark(key, false);
    if (failures.length > 0)
      setError(t("marketplace.error.uninstallPartial", { name: plugin.name, failures: failures.join(" ") }), lastCause);
    else setNotice(t("marketplace.notice.appDisconnected", { name: plugin.name }));
  }

  async function removeServer(id: string) {
    const serverId = props.pluginServerId;
    if (!serverId) {
      setError(t("marketplace.error.uninstallNoServer"));
      return false;
    }
    const name = servers().find((server) => server.id === id)?.name ?? "";
    const next = await run(() =>
      changeMcpServers((target) => calls().mcp.removeMcpServer({ mcpServerId: id }, target)),
    );
    if (!next) return false;
    setNotice(t("marketplace.notice.serverRemoved", { name }));
    return true;
  }

  function openPluginUrl(url: string) {
    const safe = safeBrowserUrl(url);
    if (!safe) return;
    void calls()
      .openUrl(safe)
      .catch((cause) => setError(t("marketplace.error.openLink"), cause));
  }

  const stopDialogs = () => {
    untrack(connecting)?.settle(null);
    untrack(skillConfirm)?.settle(false);
    untrack(serverReplace)?.settle(false);
    setUninstalling(null);
  };
  createEffect(
    () => props.open,
    (open) => {
      if (!open) stopDialogs();
    },
  );
  onCleanup(() => {
    untrack(connecting)?.settle(null);
    untrack(skillConfirm)?.settle(false);
    untrack(serverReplace)?.settle(false);
  });

  const model: MarketplaceModel = {
    loadSkill,
    agents,
    activeAgentId,
    readSkills,
    skillRead: (agentId) => skills.read[agentId] ?? "idle",
    installedSkill,
    installedSkills,
    skillBusy,
    changeSkill,
    setSkillEnabled,
    updateSkill,
    get readGithubSkills() {
      return props.githubSkills && skillCalls().readGithub ? readGithubSkills : undefined;
    },
    get createSkill() {
      return props.onCreateSkill;
    },
    get trySkill() {
      return props.onTrySkill;
    },
    get universalSkillIds() {
      return props.hostServerId ? undefined : universalSkillIds;
    },

    apps,
    canConnectApps: () => Boolean(props.pluginServerId),
    appsBlocked: () => props.pluginsBlocked,
    appBusy: (id) => Boolean(busy[`app:${id}`]) || connector(id)?.busy() === true,
    connectApp: (app) => installPlugin(app.plugin),
    reconnectApp: (app, appId, accountId) => reconnectPluginApp(app.plugin, appId, accountId),
    addAccount: (app, appId) => {
      const entry = app.plugin.apps.find((candidate) => candidate.id === appId);
      return entry ? addPluginAccount(app.plugin, entry) : Promise.resolve(false);
    },
    renameAccount: (app, accountId, name) => {
      const entry = app.plugin.apps.find((candidate) => heldApps(candidate).some((row) => row.id === accountId));
      return entry ? renamePluginAccount(app.plugin, entry, accountId, name) : Promise.resolve(false);
    },
    removeAccount: (app, accountId) => {
      const entry = app.plugin.apps.find((candidate) => heldApps(candidate).some((row) => row.id === accountId));
      return entry ? removePluginAccount(app.plugin, entry, accountId) : Promise.resolve(false);
    },
    get macAutomation() {
      return requestMacAutomation() ? macAutomation : undefined;
    },
    get macAppsUnavailable() {
      return props.macAppsUnavailable;
    },
    disconnectApp: (app) => setUninstalling(app.plugin),
    removeServer,
    get mcpAccess() {
      return accessServers() ? mcpAccess : undefined;
    },
    get servers() {
      return props.pluginServerId ? serverSlotsBuilt : undefined;
    },
    get runPrompt() {
      const run = props.onRunPluginPrompt;
      const agentId = pluginAgentId();
      return run && agentId ? (prompt: MarketplacePluginPrompt) => run(agentId, prompt) : undefined;
    },
    openUrl: openPluginUrl,
    connector,

    error,
    errorReference: errorCode,
    clearError: () => setError(null),
    notice,
  };

  return {
    model,
    appStatesRead,
    connecting,
    uninstalling,
    skillConfirm,
    serverReplace,
    uninstallPlan,
    uninstallPlugin,
    uninstallBusy: (plugin: MarketplacePluginDetail) => Boolean(busy[`app:${plugin.slug}`]),
    cancelUninstall: () => setUninstalling(null),
    testPluginApp,
    signInPluginApp,
    cancelSignIn,
    copySignInLink: () => (canCopySignInLink() ? copySignInLink : undefined),
    pasteSignInAddress: () => (calls().pasteSignInAddress ? pasteSignInAddress : undefined),
    openPluginUrl,
    mcpServerApp,
    signInPluginServer,
  };
}
