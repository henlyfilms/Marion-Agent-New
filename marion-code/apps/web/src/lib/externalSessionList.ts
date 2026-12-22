import { replaceEqualDeep } from "@tanstack/react-router";

import {
  listExternalSessions,
  updateExternalSession,
  type ExternalSessionList,
  type ExternalSessionListContent,
  type ExternalSessionUpdate,
} from "./externalSessions";

export interface ExternalSessionListState {
  readonly content: ExternalSessionListContent | null;
  readonly error: string | null;
}

export interface ExternalSessionListHost {
  readonly list: (version: string | null) => Promise<ExternalSessionList>;
  readonly update: (update: ExternalSessionUpdate) => Promise<void>;
}

function withUpdate(
  content: ExternalSessionListContent,
  { id, title, archived, hidden }: ExternalSessionUpdate,
): ExternalSessionListContent {
  return {
    ...content,
    sessions: content.sessions
      .filter((session) => !(hidden && session.id === id))
      .map((session) =>
        session.id === id
          ? {
              ...session,
              title: title ?? session.title,
              archived: archived ?? session.archived,
            }
          : session,
      ),
  };
}

export function createExternalSessionList(host: ExternalSessionListHost) {
  const listeners = new Set<() => void>();
  let state: ExternalSessionListState = { content: null, error: null };
  let version: string | null = null;
  let reading: Promise<void> | null = null;
  let changes = 0;

  const set = (next: ExternalSessionListState) => {
    if (next.content === state.content && next.error === state.error) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const read = async (): Promise<void> => {
    const changesBefore = changes;
    try {
      const answer = await host.list(version);
      if (changes !== changesBefore) return await read();
      version = answer.version;
      set({
        content:
          answer.content === null
            ? state.content
            : replaceEqualDeep(state.content, answer.content),
        error: null,
      });
    } catch (error) {
      set({
        content: state.content,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const refresh = (): Promise<void> => {
    reading ??= read().finally(() => {
      reading = null;
    });
    return reading;
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read: () => state,
    refresh,
    update: async (update: ExternalSessionUpdate): Promise<void> => {
      changes += 1;
      version = null;
      if (state.content !== null) {
        set({ content: withUpdate(state.content, update), error: state.error });
      }
      try {
        await host.update(update);
      } finally {
        changes += 1;
        version = null;
        void refresh();
      }
    },
  };
}

export const externalSessionList = createExternalSessionList({
  list: listExternalSessions,
  update: updateExternalSession,
});
