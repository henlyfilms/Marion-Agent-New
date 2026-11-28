import { isDynamicRecord } from "@openbot/contracts/runtime-values";

export type ComposioCall = "read" | "write" | "unreadable";

const READ_META_TOOLS: ReadonlySet<string> = new Set([
  "composio_search_tools",
  "composio_get_tool_schemas",
  "composio_list_toolkits",
  "composio_check_active_connection",
  "composio_check_active_connections",
  "composio_get_required_parameters",
  "composio_get_connected_accounts",
]);

const EXECUTE_META_TOOLS: ReadonlySet<string> = new Set([
  "composio_multi_execute_tool",
  "composio_execute_tool",
  "composio_execute_action",
]);

const READ_VERBS: ReadonlySet<string> = new Set([
  "get",
  "list",
  "search",
  "fetch",
  "find",
  "read",
  "retrieve",
  "query",
  "describe",
  "check",
  "view",
  "count",
  "lookup",
  "show",
]);

const WRITE_WORDS: ReadonlySet<string> = new Set([
  "send",
  "create",
  "update",
  "delete",
  "remove",
  "add",
  "post",
  "reply",
  "forward",
  "move",
  "archive",
  "trash",
  "modify",
  "patch",
  "put",
  "set",
  "edit",
  "upload",
  "insert",
  "invite",
  "share",
  "publish",
  "merge",
  "close",
  "star",
  "mark",
  "pay",
  "charge",
  "execute",
  "run",
  "approve",
]);

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter(Boolean);
}

export function isComposioTool(namespace: string | null, toolName: string): boolean {
  if (namespace !== null && /composio/iu.test(namespace)) return true;
  return /^composio_/iu.test(toolName);
}

export function composioSlugCall(slug: string): ComposioCall {
  const parts = words(slug);
  if (parts.length < 2) return "unreadable";
  const action = parts.slice(1);
  if (action.some((word) => WRITE_WORDS.has(word))) return "write";
  return READ_VERBS.has(action[0] ?? "") ? "read" : "write";
}

function slugOf(value: unknown): string | null {
  if (!isDynamicRecord(value)) return null;
  for (const key of ["tool_slug", "toolSlug", "slug", "action", "tool"]) {
    const slug = value[key];
    if (typeof slug === "string" && slug.trim()) return slug.trim();
  }
  return null;
}

function executeCall(input: unknown): ComposioCall {
  if (!isDynamicRecord(input)) return "unreadable";
  const list = input.tools ?? input.actions;
  const entries = Array.isArray(list) ? list : [input];
  if (entries.length === 0) return "unreadable";
  let call: ComposioCall = "read";
  for (const entry of entries) {
    const slug = slugOf(entry);
    if (slug === null) return "unreadable";
    const kind = composioSlugCall(slug);
    if (kind === "unreadable") return "unreadable";
    if (kind === "write") call = "write";
  }
  return call;
}

export function composioCall(toolName: string, input: unknown): ComposioCall {
  const normalized = words(toolName).join("_");
  if (READ_META_TOOLS.has(normalized)) return "read";
  if (EXECUTE_META_TOOLS.has(normalized)) return executeCall(input);
  if (normalized.startsWith("composio_")) return "write";
  return composioSlugCall(toolName);
}
