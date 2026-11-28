import {
  isWorkflowDetail,
  WORKFLOW_RUN_STATUSES,
  WORKFLOW_TRIGGER_TYPES,
  type WorkflowCatalogProvider,
  type WorkflowMediaAccountCredits,
  type WorkflowMediaCredits,
  type WorkflowMediaProviders,
  type WorkflowMediaServiceAccount,
  workflowFormatIsNewer,
  workflowGraphPlaceholders,
} from "@openbot/contracts/ipc";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import { type DynamicRecord, isDynamicRecord, isOneOf, isString } from "@openbot/contracts/runtime-values";

type Json = DynamicRecord;

function withKnown(record: Json, key: string, choices: readonly string[], fallback: string): Json {
  return isUnknownName(choices, record[key]) ? { ...record, [key]: fallback } : record;
}

function isUnknownName(choices: readonly string[], value: unknown): boolean {
  return isString(value) && !isOneOf(choices, value);
}

const onRecord =
  (map: (record: Json) => Json) =>
  (value: unknown): unknown =>
    isDynamicRecord(value) ? map(value) : value;

function mapList(record: Json, key: string, map: (item: unknown) => unknown): Json {
  const items = record[key];
  return Array.isArray(items) ? { ...record, [key]: items.map(map) } : record;
}

const runStatus = (record: Json) => withKnown(record, "status", WORKFLOW_RUN_STATUSES, "stopped");

const summary = onRecord((record) =>
  isDynamicRecord(record.lastRun) ? { ...record, lastRun: runStatus(record.lastRun) } : record,
);

const trigger = onRecord((record) => withKnown(record, "type", WORKFLOW_TRIGGER_TYPES, "manual"));

const detail = onRecord((record) => {
  const base = mapList({ ...record, summary: summary(record.summary) }, "triggers", trigger);
  const graph = base.graph;
  if (!isDynamicRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return base;
  const { nodes, edges, placeholders, newerSettings } = workflowGraphPlaceholders({
    ...graph,
    nodes: graph.nodes,
    edges: graph.edges,
  });
  const newer = workflowFormatIsNewer(record.format) || newerSettings || placeholders > 0;
  return { ...base, graph: { ...graph, nodes, edges }, ...(newer ? { needsNewerApp: true } : {}) };
});

function mapped<T>(map: (value: unknown) => unknown, decode: (value: unknown) => T) {
  return (value: unknown): T => decode(map(value));
}

export const decodeRemoteWorkflowDetail = mapped(detail, guardedDecoder(isWorkflowDetail, "remote workflow"));

export function workflowMediaProvidersOf(accounts: readonly WorkflowMediaServiceAccount[]): WorkflowMediaProviders {
  return {
    sunra: accounts.some((account) => account.provider === "sunra"),
    higgsfield: accounts.some((account) => account.provider === "higgsfield"),
    accounts,
  };
}

export function workflowMediaCreditsOf(accounts: readonly WorkflowMediaAccountCredits[]): WorkflowMediaCredits {
  const first = (provider: WorkflowCatalogProvider) =>
    accounts.find((account) => account.provider === provider)?.credits ?? null;
  return { sunra: first("sunra"), higgsfield: first("higgsfield"), accounts };
}
