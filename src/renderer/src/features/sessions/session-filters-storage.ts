import { isAgentProvider } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  ALL,
  DEFAULT_SESSION_FILTERS,
  SESSION_KIND_FILTERS,
  SESSION_SORTS,
  type SessionFilters,
} from "@marion/ui/features/sessions/session-list-view";

const STORAGE_KEY = "marion:sessions-filters:v1";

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
