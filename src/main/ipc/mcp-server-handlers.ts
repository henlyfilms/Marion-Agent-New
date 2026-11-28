import { type McpAccessSnapshot, type McpServerConfig, parseSetMcpAccessInput } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Result } from "effect";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { type McpToolRuntimes, needsManagedRuntime } from "../../backend/mcp-provider-shapes";
import { type McpAccessControl, mcpAccessSnapshot } from "../mcp-access-store";
import type { ProviderRuntimeManager } from "../provider-runtime-manager";
import type { IpcGroupHandlers } from "./define-ipc-group";
import {
  parseCancelMcpSignIn,
  parseCompleteMcpSignInRelay,
  parseMcpSignInApp,
  parseRemoveMcpServer,
  parseSaveMcpServer,
  parseSaveMcpSignInApp,
  parseSetMcpServerEnabled,
  parseTestMcpServer,
} from "./mcp-inputs";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

type McpServerService = Pick<
  AgentService,
  | "listMcpServers"
  | "saveMcpServer"
  | "removeMcpServer"
  | "setMcpServerEnabled"
  | "testMcpServer"
  | "signInMcpServer"
  | "cancelMcpSignIn"
  | "mcpSignInLink"
  | "receiveMcpSignInAddress"
  | "signOutMcpServer"
  | "listMcpSignIns"
  | "mcpSignInApp"
  | "saveMcpSignInApp"
  | "removeMcpSignInApp"
>;

export interface McpToolRuntimePreparation {
  startToolRuntimes: () => void;
  ensureToolRuntimesReady: OmitThisParameter<ProviderRuntimeManager["ensureToolRuntimesReady"]>;
  toolRuntimes: () => McpToolRuntimes;
}

export const prepareToolRuntimeForTest = Effect.fn("Mcp.prepareToolRuntimeForTest")(function* (
  config: McpServerConfig,
  preparation: McpToolRuntimePreparation,
) {
  if (yield* needsManagedRuntime(config, preparation.toolRuntimes())) {
    yield* preparation.ensureToolRuntimesReady().pipe(
      Effect.timeout(TOOL_RUNTIME_TEST_WAIT_MS),
      Effect.catch(() => Effect.void),
    );
  }
});

interface McpServerIpcDependencies {
  service: McpServerService;
  mcpAccess: McpAccessControl;
  startToolRuntimes: () => void;
  ensureToolRuntimesReady: OmitThisParameter<ProviderRuntimeManager["ensureToolRuntimesReady"]>;
  toolRuntimes: () => McpToolRuntimes;
  writeClipboard: (text: string) => Promise<void>;
}

const TOOL_RUNTIME_TEST_WAIT_MS = 60_000;
const LOCAL_OWNER = { id: "local-owner", role: "owner" } as const;

export function mcpServerIpcHandlers({
  service,
  mcpAccess,
  startToolRuntimes,
  ensureToolRuntimesReady,
  toolRuntimes,
  writeClipboard,
}: McpServerIpcDependencies): Pick<IpcGroupHandlers, "mcpServers"> {
  function localAccess(): McpAccessSnapshot {
    return mcpAccessSnapshot(
      mcpAccess,
      service.listMcpServers().map((server) => server.id),
      LOCAL_OWNER,
      [],
      () => true,
    );
  }

  return {
    mcpServers: {
      listMcpServers: scopedQueryHandler(() => service.listMcpServers()),
      saveMcpServer: scopedHandler(parseSaveMcpServer, (parsed) => {
        startToolRuntimes();
        return runCauseEffect(service.saveMcpServer(parsed));
      }),
      removeMcpServer: scopedHandler(parseRemoveMcpServer, (parsed) =>
        runCauseEffect(service.removeMcpServer(parsed).pipe(Effect.tap(() => mcpAccess.remove(parsed.mcpServerId)))),
      ),
      getMcpAccess: scopedQueryHandler(() => localAccess()),
      setMcpAccess: scopedHandler(parseSetMcpAccessInput, async (parsed) => {
        const existing = new Set(service.listMcpServers().map((server) => server.id));
        if (!existing.has(parsed.mcpServerId)) throw new Error("Invalid MCP access change.");
        const saved = await Effect.runPromise(Effect.result(mcpAccess.set(parsed, existing)));
        if (Result.isFailure(saved)) {
          if (saved.failure._tag === "McpAccessStale") throw new Error(sourceText("error.team.mcpAccessStale"));
          throw saved.failure.cause;
        }
        return localAccess();
      }),
      setMcpServerEnabled: scopedHandler(parseSetMcpServerEnabled, (parsed) => {
        if (parsed.enabled) startToolRuntimes();
        return runCauseEffect(service.setMcpServerEnabled(parsed));
      }),
      testMcpServer: scopedHandler(parseTestMcpServer, async (parsed) => {
        await runCauseEffect(
          prepareToolRuntimeForTest(parsed.config, {
            startToolRuntimes,
            ensureToolRuntimesReady,
            toolRuntimes,
          }),
        );
        return runCauseEffect(service.testMcpServer(parsed, { storedCredentials: true, signInPlace: "here" }));
      }),
      signInMcpServer: scopedHandler(parseTestMcpServer, (parsed) => runCauseEffect(service.signInMcpServer(parsed))),
      completeMcpSignInRelay: scopedHandler(parseCompleteMcpSignInRelay, (parsed) => {
        const outcome = service.receiveMcpSignInAddress(parsed);
        if (outcome === "ended") throw new Error(sourceText("error.mcp.relayEnded"));
        if (outcome === "invalid") throw new Error(sourceText("error.mcp.relayAddressInvalid"));
      }),
      cancelMcpSignIn: scopedHandler(parseCancelMcpSignIn, (parsed) => service.cancelMcpSignIn(parsed)),
      copyMcpSignInLink: scopedHandler(parseCancelMcpSignIn, (parsed) => {
        const link = service.mcpSignInLink(parsed);
        if (!link) throw new Error(sourceText("error.mcp.signInLinkNotReady"));
        return writeClipboard(link);
      }),
      signOutMcpServer: scopedHandler(parseRemoveMcpServer, (parsed) =>
        runCauseEffect(service.signOutMcpServer(parsed)),
      ),
      listMcpSignIns: scopedQueryHandler(() => service.listMcpSignIns()),
      mcpSignInApp: scopedHandler(parseMcpSignInApp, (parsed) => service.mcpSignInApp(parsed)),
      saveMcpSignInApp: scopedHandler(parseSaveMcpSignInApp, (parsed) =>
        runCauseEffect(service.saveMcpSignInApp(parsed)),
      ),
      removeMcpSignInApp: scopedHandler(parseMcpSignInApp, (parsed) =>
        runCauseEffect(service.removeMcpSignInApp(parsed)),
      ),
    },
  };
}
