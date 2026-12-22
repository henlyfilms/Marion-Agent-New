import {
  EXTERNAL_MESSAGE_LIMIT,
  type ExternalSessionList,
  type ExternalSessionTranscript,
} from "@marion/contracts/ipc";
import type { ExternalSessionsProps } from "@marion/ui/features/sessions/ExternalSessions";
import type { ExternalSessionFilters } from "@marion/ui/features/sessions/external-session-view";
import type { SessionsView } from "@marion/ui/features/sessions/session-list-view";
import { useText } from "@marion/ui/text";
import { createEffect, createStore, untrack } from "solid-js";
import { actionToast } from "../../action-toast";
import { appPort } from "../../app-port";
import { readExternalSessionsPreference, saveExternalSessionsPreference } from "./session-filters-storage";
import { externalSessionsPort } from "./sessions-port";

const LIST_MS = 3_000;
const TRANSCRIPT_MS = 1_500;
const PAGE = 100;

function pollWhileVisible(work: () => Promise<void>, every: number): () => void {
  let stopped = false;
  let timer = 0;
  const turn = async () => {
    window.clearTimeout(timer);
    if (document.visibilityState === "visible") await work();
    if (!stopped) timer = window.setTimeout(() => void turn(), every);
  };
  void turn();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}

export function createExternalSessions(): {
  view: () => SessionsView;
  setView: (view: SessionsView) => void;
  props: ExternalSessionsProps;
} {
  const { t, errorMessage } = useText();
  const port = externalSessionsPort();
  const preference = readExternalSessionsPreference();
  const [state, setState] = createStore<{
    view: SessionsView;
    filters: ExternalSessionFilters;
    phase: "loading" | "ready" | "error";
    list: ExternalSessionList | null;
    selectedId: string | null;
    limit: number;
    transcript: ExternalSessionTranscript | null;
    transcriptFailed: boolean;
    drafts: Record<string, string>;
    sendingId: string | null;
    sendErrors: Record<string, string | null>;
  }>({
    ...preference,
    phase: "loading",
    list: null,
    selectedId: null,
    limit: PAGE,
    transcript: null,
    transcriptFailed: false,
    drafts: {},
    sendingId: null,
    sendErrors: {},
  });
  const selected = () => state.selectedId ?? "";

  async function loadList(): Promise<void> {
    try {
      const list = await port.list();
      setState((draft) => {
        draft.list = list;
        draft.phase = "ready";
      });
    } catch {
      setState((draft) => {
        draft.phase = "error";
      });
    }
  }

  async function loadTranscript(): Promise<void> {
    const { selectedId: id, limit } = untrack(() => ({ selectedId: state.selectedId, limit: state.limit }));
    if (!id) return;
    const current = () => state.selectedId === id && state.limit === limit;
    try {
      const transcript = await port.read({ id, limit });
      setState((draft) => {
        if (!untrack(current)) return;
        draft.transcript = transcript;
        draft.transcriptFailed = false;
      });
    } catch {
      setState((draft) => {
        if (untrack(current)) draft.transcriptFailed = true;
      });
    }
  }

  createEffect(
    () => state.view === "desktop",
    (shown) => (shown ? pollWhileVisible(loadList, LIST_MS) : undefined),
  );
  createEffect(
    () => (state.view === "desktop" && state.selectedId ? `${state.selectedId} ${state.limit}` : null),
    (shown) => (shown ? pollWhileVisible(loadTranscript, TRANSCRIPT_MS) : undefined),
  );

  function select(id: string | null): void {
    setState((draft) => {
      if (draft.selectedId === id) return;
      draft.selectedId = id;
      draft.limit = PAGE;
      draft.transcript = null;
      draft.transcriptFailed = false;
    });
  }

  function changeFilters(filters: ExternalSessionFilters): void {
    saveExternalSessionsPreference({ view: state.view, filters });
    setState((draft) => {
      draft.filters = filters;
    });
  }

  async function send(copy: boolean): Promise<void> {
    const id = state.selectedId;
    const text = id ? (state.drafts[id] ?? "") : "";
    if (!id || !text.trim() || state.sendingId) return;
    setState((draft) => {
      draft.sendingId = id;
      draft.sendErrors[id] = null;
    });
    try {
      const result = await port.reply({ id, text, copy });
      setState((draft) => {
        if (draft.drafts[id] === text) draft.drafts[id] = "";
      });
      if (result.state === "copied") {
        changeFilters({ ...untrack(() => state.filters), terminal: true });
        if (untrack(() => state.selectedId) === id) select(result.id);
      }
      await Promise.all([loadList(), loadTranscript()]);
    } catch (error) {
      setState((draft) => {
        draft.sendErrors[id] = errorMessage(error, t("app.externalSessions.reply.failed"));
      });
    } finally {
      setState((draft) => {
        draft.sendingId = null;
      });
    }
  }

  async function run(work: Promise<void>, failure: string): Promise<void> {
    try {
      await work;
      await Promise.all([loadList(), loadTranscript()]);
    } catch (error) {
      actionToast.error(errorMessage(error, failure));
    }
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
        return state.drafts[selected()] ?? "";
      },
      get sending() {
        return state.sendingId !== null;
      },
      get sendError() {
        return state.sendErrors[selected()] ?? null;
      },
      onFiltersChange: changeFilters,
      onSelect: select,
      onDraftChange: (text) =>
        setState((draft) => {
          if (draft.selectedId) draft.drafts[draft.selectedId] = text;
        }),
      onSend: (copy) => void send(copy),
      onStop: () => void run(port.stop(selected()), t("app.externalSessions.reply.failed")),
      onEarlier: () =>
        setState((draft) => {
          draft.limit = Math.min(EXTERNAL_MESSAGE_LIMIT, draft.limit + PAGE);
        }),
      onOpenApp: () => void run(port.open(selected()), t("app.externalSessions.openFailed")),
      onOpenLink: (url) => void appPort().openUrl(url),
      onClaudeReplies: (on) => void run(port.setClaudeReplies(on), t("app.externalSessions.claude.failed")),
      onRetry: () => void loadList(),
    },
  };
}
