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

  it("starts a thread without host options only", () => {
    expect(phoneCodeActionAllowed("orchestration.launchThread", { title: "Notes" }, false)).toBe(true);
    expect(phoneCodeActionAllowed("orchestration.launchThread", { hostOptions: { mcpServers: {} } }, false)).toBe(
      false,
    );
    expect(phoneCodeActionAllowed("orchestration.launchThread", "text", false)).toBe(false);
  });
});
