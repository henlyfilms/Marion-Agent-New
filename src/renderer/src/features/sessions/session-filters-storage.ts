import { EXTERNAL_SESSION_APPS, isAgentProvider } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  DEFAULT_EXTERNAL_SESSION_FILTERS,
  type ExternalSessionFilters,
} from "@marion/ui/features/sessions/external-session-view";
import {
  ALL,
  DEFAULT_SESSION_FILTERS,
  SESSION_KIND_FILTERS,
  SESSION_SORTS,
  SESSIONS_VIEWS,
  type SessionFilters,
  type SessionsView,
} from "@marion/ui/features/sessions/session-list-view";

const STORAGE_KEY = "marion:sessions-filters:v1";
const EXTERNAL_STORAGE_KEY = "marion:external-sessions:v1";
const SEEN_STORAGE_KEY = "marion:external-sessions-seen:v1";
const SEEN_LIMIT = 300;

function decodeFilters(value: unknown): SessionFilters {
  if (!isDynamicRecord(value)) return DEFAULT_SESSION_FILTERS;
  const kind = SESSION_KIND_FILTERS.find((candidate) => candidate === value.kind);
  const sort = SESSION_SORTS.find((candidate) => candidate === value.sort);
  const provider = value.provider === ALL || isAgentProvider(value.provider) ? value.provider : ALL;
  return {
    kind: kind ?? DEFAULT_SESSION_FILTERS.kind,
    provider,
    agentId: isString(value.agentId) && value.agentId.length > 0 ? value.agentId : ALL,
    sort: sort ?? DEFAULT_SESSION_FILTERS.sort,
  };
}

export function readSessionFilters(): SessionFilters {
  try {
    return decodeFilters(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null"));
  } catch {
    return DEFAULT_SESSION_FILTERS;
  }
}

export function saveSessionFilters(filters: SessionFilters): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(filters));
  } catch {
    return;
  }
}

export interface ExternalSessionsPreference {
  view: SessionsView;
  filters: ExternalSessionFilters;
}

function decodeExternalPreference(value: unknown): ExternalSessionsPreference {
  if (!isDynamicRecord(value)) return { view: "marion", filters: DEFAULT_EXTERNAL_SESSION_FILTERS };
  return {
    view: SESSIONS_VIEWS.find((view) => view === value.view) ?? "marion",
    filters: {
      app: EXTERNAL_SESSION_APPS.find((app) => app === value.app) ?? ALL,
      terminal: value.terminal === true,
      query: "",
    },
  };
}

export function readExternalSessionsPreference(): ExternalSessionsPreference {
  try {
    return decodeExternalPreference(JSON.parse(window.localStorage.getItem(EXTERNAL_STORAGE_KEY) ?? "null"));
  } catch {
    return decodeExternalPreference(null);
  }
}

export function saveExternalSessionsPreference({ view, filters }: ExternalSessionsPreference): void {
  try {
    window.localStorage.setItem(
      EXTERNAL_STORAGE_KEY,
      JSON.stringify({ view, app: filters.app, terminal: filters.terminal }),
    );
  } catch {
    return;
  }
}

export function readSeenSessions(): Map<string, number> {
  try {
    const value = JSON.parse(window.localStorage.getItem(SEEN_STORAGE_KEY) ?? "null");
    if (!isDynamicRecord(value)) return new Map();
    return new Map(Object.entries(value).flatMap(([id, at]) => (typeof at === "number" ? [[id, at]] : [])));
  } catch {
    return new Map();
  }
}

export function saveSeenSessions(seen: ReadonlyMap<string, number>): void {
  try {
    const kept = [...seen].sort((left, right) => right[1] - left[1]).slice(0, SEEN_LIMIT);
    window.localStorage.setItem(SEEN_STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    return;
  }
}
