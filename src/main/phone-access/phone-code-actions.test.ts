import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PHONE_CODE_ALLOWED_ACTIONS,
  PHONE_CODE_REFUSED_ACTIONS,
  PHONE_CODE_TERMINAL_ACTIONS,
  phoneCodeActionAllowed,
} from "./phone-code-actions";

const contracts = resolve(import.meta.dirname, "../../../marion-code/packages/contracts/src");

function methodValues(file: string, name: string): string[] {
  const source = readFileSync(resolve(contracts, file), "utf8");
  const start = source.indexOf(`export const ${name} = {`);
  const end = source.indexOf("} as const;", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return [...source.slice(start, end).matchAll(/:\s*"([^"]+)"/gu)].map((match) => match[1] ?? "");
}

const contractTags = [
  ...methodValues("rpc.ts", "WS_METHODS"),
  ...methodValues("orchestrationV2.ts", "ORCHESTRATION_V2_WS_METHODS"),
].sort();

const decided: readonly string[] = [
  ...PHONE_CODE_ALLOWED_ACTIONS,
  ...PHONE_CODE_REFUSED_ACTIONS,
  ...PHONE_CODE_TERMINAL_ACTIONS,
];

describe("Marion Code actions on the phone", () => {
  it("names every RPC of the Marion Code server through the two method lists", () => {
    const source = readFileSync(resolve(contracts, "rpc.ts"), "utf8");
    const named = [...source.matchAll(/Rpc\.make\(\s*([A-Za-z_][A-Za-z0-9_]*)\./gu)].map((match) => match[1]);
    const sites = [...source.matchAll(/Rpc\.make\(/gu)].length;

    expect(named).toHaveLength(sites);
    expect(new Set(named)).toEqual(new Set(["WS_METHODS", "ORCHESTRATION_V2_WS_METHODS"]));
    expect(contractTags.length).toBeGreaterThan(200);
  });

  it("gives every RPC of the Marion Code server one decision", () => {
    const undecided = contractTags.filter((tag) => !decided.includes(tag));
    const twice = decided.filter((tag, index) => decided.indexOf(tag) !== index);
    const unknown = decided.filter((tag) => !contractTags.includes(tag));

    expect(undecided).toEqual([]);
    expect(twice).toEqual([]);
    expect(unknown).toEqual([]);
  });

  it("refuses every action that is not on the allow-list", () => {
    for (const tag of PHONE_CODE_REFUSED_ACTIONS) expect(phoneCodeActionAllowed(tag, {}, true)).toBe(false);
    expect(phoneCodeActionAllowed("server.newAction", {}, true)).toBe(false);
    expect(phoneCodeActionAllowed("", {}, true)).toBe(false);
  });

  it("opens the terminal only when the owner allows it", () => {
    for (const tag of PHONE_CODE_TERMINAL_ACTIONS) {
      expect(phoneCodeActionAllowed(tag, {}, false)).toBe(false);
      expect(phoneCodeActionAllowed(tag, {}, true)).toBe(true);
    }
  });

  it("keeps the actions that change how the Mac works off the phone", () => {
    for (const tag of [
      "server.updateSettings",
      "server.updateProvider",
      "server.setAcpRegistryProvider",
      "server.prepareAcpRegistryAgent",
      "server.uninstallAcpRegistryManagedBinary",
      "server.checkSecretSource",
      "server.setHostDefaultRuntimeMode",
      "server.setHostProviderDriverEnabled",
      "workspace.approveLayoutCommands",
      "sourceControl.publishRepository",
      "issueTrackers.connect",
      "scheduledTasks.rotateWebhookToken",
      "threadHandoff.start",
      "orchestration.setThreadHostOptions",
      "mcpApps.callTool",
    ])
      expect(phoneCodeActionAllowed(tag, {}, true)).toBe(false);
  });

  it("lets Builder commands through and keeps others out", () => {
    const allowed = (payload: unknown) => phoneCodeActionAllowed("orchestration.dispatchCommand", payload, false);

    expect(allowed({ type: "message.dispatch" })).toBe(true);
    expect(allowed({ type: "runtime-request.respond", decision: "accept" })).toBe(true);
    expect(allowed({ type: "run.interrupt" })).toBe(true);
    expect(allowed({ type: "thread.create", title: "Notes" })).toBe(true);
    expect(allowed({ type: "thread.create", toolOverrides: {} })).toBe(false);
    expect(allowed({ type: "thread.create", initialMessage: {} })).toBe(false);
    expect(allowed({ type: "thread.workspace.move" })).toBe(false);
    expect(allowed({ type: "thread.guest-share.open" })).toBe(false);
    expect(allowed({ type: "delegated_task.remote.request" })).toBe(false);
    expect(allowed({})).toBe(false);
    expect(allowed(null)).toBe(false);
  });

  it("lets through only the fields that the Marion Code page sends", () => {
    const allowed = (payload: unknown) => phoneCodeActionAllowed("orchestration.dispatchCommand", payload, false);
    const send = {
      type: "message.dispatch",
      commandId: "c",
      threadId: "t",
      messageId: "m",
      createdBy: "user",
      creationSource: "web",
      text: "hi",
      attachments: [],
      context: { version: 1, records: [] },
      dispatchMode: { type: "start_immediately" },
    };
    expect(allowed(send)).toBe(true);
    expect(allowed({ ...send, dispatchMode: { type: "queue_after_active" } })).toBe(true);
    for (const field of [
      "notification",
      "guestMessageId",
      "scheduledTaskId",
      "senderThreadId",
      "linkedSender",
      "delegatedCompletion",
      "outputSchema",
      "explicitQueue",
      "steerFollowUpOfRunId",
      "usageLimitRecoveryRequestId",
    ])
      expect(allowed({ ...send, [field]: "x" }), field).toBe(false);
    expect(allowed({ ...send, createdBy: "agent" })).toBe(false);
    expect(allowed({ ...send, context: { version: 1, records: [], guest: {} } })).toBe(false);
    expect(allowed({ ...send, dispatchMode: { type: "defer_start", workspaceStrategy: {} } })).toBe(false);

    const fork = {
      type: "thread.fork",
      commandId: "c",
      createdBy: "user",
      sourceThreadId: "a",
      targetThreadId: "b",
      sourcePoint: { type: "latest_stable" },
      sideChat: true,
    };
    expect(allowed(fork)).toBe(true);
    expect(allowed({ ...fork, createdAt: "2026-01-01" })).toBe(false);

    const edit = { type: "queued-run.edit", commandId: "c", threadId: "t", runId: "r", text: "x" };
    expect(allowed(edit)).toBe(true);
    expect(allowed({ ...edit, notification: {} })).toBe(false);

    const metadata = { type: "thread.metadata.update", commandId: "c", threadId: "t", title: "T" };
    expect(allowed(metadata)).toBe(true);
    expect(allowed({ ...metadata, linkedPullRequest: {} })).toBe(false);
    expect(allowed({ ...metadata, continuation: {} })).toBe(false);

    const create = { type: "thread.create", commandId: "c", threadId: "t", projectId: "p", createdBy: "user" };
    expect(allowed({ ...create, runtimeMode: "full-access" })).toBe(true);
    for (const field of ["titleRenamed", "group", "toolOverrides", "linkOrigin", "workflowRun", "initialMessage"])
      expect(allowed({ ...create, [field]: {} }), field).toBe(false);
  });

  it("starts a thread with the page fields and a plain first message only", () => {
    const launch = (payload: unknown) => phoneCodeActionAllowed("orchestration.launchThread", payload, false);
    const base = {
      commandId: "c",
      threadId: "t",
      projectId: "p",
      runtimeMode: "full-access",
      workspaceStrategy: { type: "root" },
      initialMessage: { messageId: "m", text: "hi", attachments: [] },
    };
    expect(launch(base)).toBe(true);
    expect(launch({ ...base, initialMessage: { ...base.initialMessage, createdBy: "agent" } })).toBe(false);
    expect(launch({ ...base, initialMessage: { ...base.initialMessage, notification: {} } })).toBe(false);
    expect(launch({ ...base, scheduledTaskId: "s" })).toBe(false);
    expect(phoneCodeActionAllowed("server.listTextGeneratorModels", {}, false)).toBe(true);
    expect(phoneCodeActionAllowed("server.listTextGeneratorModels", { config: { baseUrl: "http://x" } }, false)).toBe(
      false,
    );
  });

  it("starts a thread without host options only", () => {
    expect(phoneCodeActionAllowed("orchestration.launchThread", { title: "Notes" }, false)).toBe(true);
    expect(phoneCodeActionAllowed("orchestration.launchThread", { hostOptions: { mcpServers: {} } }, false)).toBe(
      false,
    );
    expect(phoneCodeActionAllowed("orchestration.launchThread", "text", false)).toBe(false);
  });
});
