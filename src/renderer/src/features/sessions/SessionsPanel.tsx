import {
  type AgentProviderId,
  type ConversationWorkRunProvider,
  LOCAL_SERVER_ID,
  type SessionList,
  type SessionRow,
} from "@marion/contracts/ipc";
import { ConfirmDialog } from "@marion/ui";
import { SessionsPage } from "@marion/ui/features/sessions/SessionsPage";
import type { SessionFilters } from "@marion/ui/features/sessions/session-list-view";
import { currentText, useText } from "@marion/ui/text";
import { createStore, onSettled, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { appPort } from "../../app-port";
import { useNavigation } from "../../navigation";
import { holdViewSwap } from "../../view-swap";
import { useAuth } from "../account/account-context";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import { useAgents } from "../agents/agents-context";
import { workRunSessionUsage } from "../conversation/work-run-session";
import { useOptionalMarionCode } from "../marion-code/marion-code-context";
import { useServers } from "../servers/servers-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useWindowPage } from "../window/window-page-context";
import { createExternalSessions } from "./external-sessions-controller";
import { readSessionFilters, saveSessionFilters } from "./session-filters-storage";
import { desktopSessionsSource, type SessionsSource } from "./sessions-port";

const REFRESH_MS = 8_000;

const WORK_RUN_PROVIDER: Partial<Record<AgentProviderId, ConversationWorkRunProvider>> = {
  claude: "claude",
  codex: "codex",
  antigravity: "antigravity",
  opencode: "opencode",
  ollama: "ollama",
};

interface SessionsPanelProps {
  hostName: string;
  onBack: () => void;
  source?: SessionsSource | undefined;
}

export function SessionsPanel(props: SessionsPanelProps) {
  const { agentList } = useAgents();
  const { selectAgent, openAgentMessage } = useNavigation();
  const threads = useAgentThreads();
  const windowPage = useWindowPage();
  const auth = useAuth();
  const source = props.source ?? desktopSessionsSource();
  const [state, setState] = createStore<{
    phase: "loading" | "ready" | "error";
    list: SessionList | null;
    filters: SessionFilters;
    archivedRow: SessionRow | null;
  }>({ phase: "loading", list: null, filters: readSessionFilters(), archivedRow: null });
  const marionCode = useOptionalMarionCode();
  const { activeServerId } = useServers();
  const external = createExternalSessions(untrack(activeServerId) ?? LOCAL_SERVER_ID, ({ workspaceRoot, threadId }) => {
    if (marionCode && !marionCode.open()) marionCode.openMarionCode(workspaceRoot, threadId);
  });
  let generation = 0;

  async function load(): Promise<void> {
    const request = ++generation;
    try {
      const list = await source.list();
      if (request !== generation) return;
      setState((draft) => {
        draft.list = list;
        draft.phase = "ready";
      });
    } catch {
      if (request !== generation) return;
      setState((draft) => {
        draft.phase = "error";
      });
    }
  }

  onSettled(() => {
    holdViewSwap(load());
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible" && external.view() === "marion") void load();
    }, REFRESH_MS);
    return () => {
      generation++;
      window.clearInterval(timer);
    };
  });

  function changeFilters(filters: SessionFilters): void {
    saveSessionFilters(filters);
    setState((draft) => {
      draft.filters = filters;
    });
  }

  async function openChat(row: SessionRow): Promise<void> {
    if (row.taskId !== null && (await threads.isArchived(row.agentId, row.taskId))) {
      setState((draft) => {
        draft.archivedRow = row;
      });
      return;
    }
    await showChat(row);
  }

  async function restoreAndOpen(row: SessionRow): Promise<void> {
    if (row.taskId === null || !(await threads.reopen(row.agentId, row.taskId))) return;
    setState((draft) => {
      draft.archivedRow = null;
    });
    await showChat(row);
  }

  async function showChat(row: SessionRow): Promise<void> {
    windowPage.showAgents();
    selectAgent(row.agentId);
    if (row.taskId !== null) {
      if (row.messageId) await threads.openAt(row.agentId, row.taskId, row.messageId);
      else threads.open(row.agentId, row.taskId);
      return;
    }
    if (!row.messageId) return;
    if (!(await openAgentMessage(row.agentId, row.messageId)))
      actionToast.error(currentText().t("app.sessions.open.missing"));
  }

  const frame = createPageHeaderFrame();
  const { t } = useText();
  return (
    <>
      <SessionsPage
        phase={state.phase}
        list={state.list}
        agents={agentList()}
        filters={state.filters}
        onFiltersChange={changeFilters}
        plan={(provider) => {
          const workRunProvider = WORK_RUN_PROVIDER[provider];
          return workRunProvider ? workRunSessionUsage(auth.accountUsage(), workRunProvider) : null;
        }}
        onOpenChat={(row) => void openChat(row)}
        onOpenLink={(url) => void appPort().openUrl(url)}
        onRetry={() => void load()}
        onBack={props.onBack}
        frame={frame()}
        hostName={props.hostName}
        view={external.view()}
        onViewChange={external.setView}
        external={external.props}
      />
      <ConfirmDialog
        open={state.archivedRow !== null}
        tone="default"
        title={t("app.sessions.archived.title")}
        description={t("app.sessions.archived.description")}
        confirmLabel={t("conversation.threads.restore")}
        initialFocus="cancel"
        onCancel={() =>
          setState((draft) => {
            draft.archivedRow = null;
          })
        }
        onConfirm={() => {
          const row = state.archivedRow;
          return row ? restoreAndOpen(row) : undefined;
        }}
      />
    </>
  );
}
