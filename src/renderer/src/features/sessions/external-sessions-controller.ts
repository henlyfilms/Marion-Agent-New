import {
  EXTERNAL_MESSAGE_LIMIT,
  type ExternalSessionContinueResult,
  type ExternalSessionListContent,
} from "@marion/contracts/ipc";
import type { ExternalSessionConversation, ExternalSessionsProps } from "@marion/ui/features/sessions/ExternalSessions";
import {
  type ExternalSessionFilters,
  firstNewMessage,
  latestMessageAt,
} from "@marion/ui/features/sessions/external-session-view";
import type { SessionsView } from "@marion/ui/features/sessions/session-list-view";
import { useText } from "@marion/ui/text";
import { createEffect, createStore, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { appPort } from "../../app-port";
import { createScopeGuard } from "../../scope-lifetime";
import {
  changeExternalSessionReply,
  externalReplyMessageId,
  externalSessionReply,
  forgetExternalReplyMessageId,
} from "./external-session-replies";
import {
  readExternalSessionsPreference,
  readSeenSessions,
  saveExternalSessionsPreference,
  saveSeenSessions,
} from "./session-filters-storage";
import { externalSessionsPort } from "./sessions-port";

const LIST_MS = 3_000;
const TRANSCRIPT_MS = 1_500;
const PAGE = 100;
const KEPT_CONVERSATIONS = 12;

function pollWhileVisible(work: () => Promise<void>, every: number): () => void {
  let stopped = false;
  let timer = 0;
  const turn = async () => {
    window.clearTimeout(timer);
    if (document.visibilityState === "visible") await work();
    if (!stopped) timer = window.setTimeout(() => void turn(), every);
  };
  const wake = () => {
    if (document.visibilityState === "visible") void turn();
  };
  document.addEventListener("visibilitychange", wake);
  void turn();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", wake);
  };
}

interface KeptConversation {
  limit: number;
  conversation: ExternalSessionConversation;
}

function newestPage({ limit, conversation }: KeptConversation): KeptConversation {
  if (limit <= PAGE) return { limit, conversation };
  const messages = conversation.messages.slice(-PAGE);
  const earlier = conversation.earlier || conversation.messages.length > messages.length;
  return { limit: 0, conversation: { ...conversation, messages, earlier } };
}

export function createExternalSessions(
  serverId: string,
  openContinued: (thread: ExternalSessionContinueResult) => void,
): {
  view: () => SessionsView;
  setView: (view: SessionsView) => void;
  props: ExternalSessionsProps;
} {
  const { t, errorMessage } = useText();
  const port = externalSessionsPort();
  const preference = readExternalSessionsPreference();
  const seen = readSeenSessions();
  const kept = new Map<string, KeptConversation>();
  const mounted = createScopeGuard();
  let seenBefore: number | null = null;
  let listVersion: string | null = null;
  const [state, setState] = createStore<{
    view: SessionsView;
    filters: ExternalSessionFilters;
    phase: "loading" | "ready" | "error";
    list: ExternalSessionListContent | null;
    selectedId: string | null;
    limit: number;
    transcript: ExternalSessionConversation | null;
    transcriptFailed: boolean;
  }>({
    ...preference,
    phase: "loading",
    list: null,
    selectedId: null,
    limit: PAGE,
    transcript: null,
    transcriptFailed: false,
  });
  const selected = () => state.selectedId ?? "";
  const reply = () => externalSessionReply(serverId, selected());
  const shown = (id: string) => mounted() && untrack(() => state.view === "desktop" && state.selectedId === id);

  async function loadList(): Promise<void> {
    try {
      const { version, content } = await port.list({ version: listVersion });
      listVersion = version;
      setState((draft) => {
        if (content) draft.list = content;
        draft.phase = "ready";
      });
    } catch {
      setState((draft) => {
        draft.phase = "error";
      });
    }
  }

  function keep(id: string, entry: KeptConversation): void {
    kept.delete(id);
    kept.set(id, entry);
    for (const old of kept.keys()) {
      if (kept.size <= KEPT_CONVERSATIONS) break;
      kept.delete(old);
    }
    const latest = latestMessageAt(entry.conversation.messages);
    if (latest === null || latest <= (seen.get(id) ?? 0)) return;
    seen.set(id, latest);
    saveSeenSessions(seen);
  }

  async function loadTranscript(): Promise<void> {
    const { selectedId: id, limit } = untrack(() => ({ selectedId: state.selectedId, limit: state.limit }));
    if (!id) return;
    const isCurrent = () => untrack(() => state.selectedId === id && state.limit === limit);
    const known = kept.get(id);
    const version = known?.limit === limit ? known.conversation.version : null;
    try {
      const { content, ...facts } = await port.read({ id, limit, version });
      if (!isCurrent()) return;
      const current = kept.get(id)?.conversation;
      if (!content && !current) return;
      const messages = content?.messages ?? current?.messages ?? [];
      const conversation: ExternalSessionConversation = {
        ...facts,
        messages,
        earlier: content?.earlier ?? current?.earlier ?? false,
        newFrom: firstNewMessage(messages, seenBefore),
      };
      keep(id, { limit, conversation });
      setState((draft) => {
        if (content || draft.transcript?.session.id !== id) draft.transcript = conversation;
        else Object.assign(draft.transcript, facts);
        draft.transcriptFailed = false;
      });
    } catch {
      if (isCurrent())
        setState((draft) => {
          draft.transcriptFailed = true;
        });
    }
  }

  createEffect(
    () => state.view === "desktop",
    (shown) => (shown ? pollWhileVisible(loadList, LIST_MS) : void loadList()),
  );
  createEffect(
    () => (state.view === "desktop" && state.selectedId ? `${state.selectedId} ${state.limit}` : null),
    (shown) => (shown ? pollWhileVisible(loadTranscript, TRANSCRIPT_MS) : undefined),
  );

  function select(id: string | null): void {
    if (untrack(() => state.selectedId) === id) return;
    const old = id === null ? undefined : kept.get(id);
    const known = old && newestPage(old);
    if (id !== null && known) kept.set(id, known);
    seenBefore = id === null ? null : (seen.get(id) ?? null);
    setState((draft) => {
      draft.selectedId = id;
      if (id === null) return;
      draft.limit = PAGE;
      draft.transcript = known
        ? { ...known.conversation, newFrom: firstNewMessage(known.conversation.messages, seenBefore) }
        : null;
      draft.transcriptFailed = false;
    });
  }

  async function send(): Promise<void> {
    const id = state.selectedId;
    if (!id) return;
    const { text, sending } = externalSessionReply(serverId, id);
    if (!text.trim() || sending) return;
    const messageId = externalReplyMessageId(serverId, id, text);
    const failed = t("app.externalSessions.reply.failed");
    changeExternalSessionReply(serverId, id, (draft) => {
      draft.sending = true;
      draft.error = null;
    });
    try {
      const thread = await port.continue({ id, messageId, text });
      forgetExternalReplyMessageId(serverId, id);
      changeExternalSessionReply(serverId, id, (draft) => {
        if (draft.text === text) draft.text = "";
        draft.sending = false;
      });
      if (shown(id)) openContinued(thread);
      if (mounted()) await loadList();
    } catch (error) {
      changeExternalSessionReply(serverId, id, (draft) => {
        draft.error = errorMessage(error, failed);
        draft.sending = false;
      });
    }
  }

  async function openApp(): Promise<void> {
    try {
      await port.open(selected());
    } catch (error) {
      actionToast.error(errorMessage(error, t("app.externalSessions.openFailed")));
    }
  }

  function continued(): ExternalSessionContinueResult | null {
    return state.list?.sessions.find(({ id }) => id === state.selectedId)?.continued ?? null;
  }

  return {
    view: () => state.view,
    setView: (view) => {
      saveExternalSessionsPreference({ view, filters: state.filters });
      setState((draft) => {
        draft.view = view;
      });
    },
    props: {
      get phase() {
        return state.phase;
      },
      get list() {
        return state.list;
      },
      get filters() {
        return state.filters;
      },
      get selectedId() {
        return state.selectedId;
      },
      get transcript() {
        return state.transcript;
      },
      get transcriptFailed() {
        return state.transcriptFailed;
      },
      get draft() {
        return reply().text;
      },
      get sending() {
        return reply().sending;
      },
      get sendError() {
        return reply().error;
      },
      onFiltersChange: (filters) => {
        saveExternalSessionsPreference({ view: state.view, filters });
        setState((draft) => {
          draft.filters = filters;
        });
      },
      onSelect: select,
      onDraftChange: (text) => {
        const id = state.selectedId;
        if (id)
          changeExternalSessionReply(serverId, id, (draft) => {
            draft.text = text;
          });
      },
      onSend: () => void send(),
      onOpenContinued: () => {
        const thread = continued();
        if (thread) openContinued({ workspaceRoot: thread.workspaceRoot, threadId: thread.threadId });
      },
      onEarlier: () =>
        setState((draft) => {
          draft.limit = Math.min(EXTERNAL_MESSAGE_LIMIT, draft.limit * 2);
        }),
      onOpenApp: () => void openApp(),
      onOpenLink: (url) => void appPort().openUrl(url),
      onRetry: () => void loadList(),
    },
  };
}
