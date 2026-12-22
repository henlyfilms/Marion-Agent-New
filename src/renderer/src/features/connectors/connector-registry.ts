import type { ServerSummary } from "@marion/contracts/ipc";
import { CONNECTOR_IDS, type ConnectorId } from "@marion/ui/features/connectors/connectors";
import { createEffect, createMemo, untrack } from "solid-js";
import { createBitwardenConnector } from "./bitwarden-connector";
import { type BitwardenConnectorPort, bitwardenConnectorPort } from "./bitwarden-connector-port";
import type { ConnectorController } from "./connector-controller";
import { createGitHubConnector } from "./github-connector";
import type { GitHubConnectorPort } from "./github-connector-port";
import { createGmailConnector, type GmailAgents } from "./gmail-connector";
import { type GmailConnectorPort, gmailConnectorPort } from "./gmail-connector-port";
import { createOnePasswordConnector } from "./onepassword-connector";
import { type OnePasswordConnectorPort, onePasswordConnectorPort } from "./onepassword-connector-port";
import { createPasswordManagerConnector } from "./password-manager-connector";
import { type PasswordManagerPort, passwordManagerPort } from "./password-manager-port";

export type ConnectorSet = Partial<Record<ConnectorId, ConnectorController>>;

export interface ConnectorTransports {
  github?: () => GitHubConnectorPort;
  onePassword?: () => OnePasswordConnectorPort;
  bitwarden?: () => BitwardenConnectorPort;
  passwordManagers?: () => PasswordManagerPort;
  gmail?: () => GmailConnectorPort;
}

export const LOCAL_CONNECTOR_TRANSPORTS = {
  onePassword: onePasswordConnectorPort,
  bitwarden: bitwardenConnectorPort,
  passwordManagers: passwordManagerPort,
  gmail: gmailConnectorPort,
} as const satisfies ConnectorTransports;

export interface ConnectorOptions {
  hostName?: () => string | undefined;
  agents?: GmailAgents;
}

export function createConnectorSet(transports: ConnectorTransports, options: ConnectorOptions): ConnectorSet {
  const set: ConnectorSet = {};
  if (transports.github) set.github = createGitHubConnector(transports.github, options.hostName);
  if (transports.onePassword) set.onepassword = createOnePasswordConnector(transports.onePassword, options.hostName);
  if (transports.bitwarden) set.bitwarden = createBitwardenConnector(transports.bitwarden, options.hostName);
  if (transports.passwordManagers) {
    set.protonpass = createPasswordManagerConnector("protonpass", transports.passwordManagers, options.hostName);
  }
  if (transports.gmail) set.gmail = createGmailConnector(transports.gmail, options.agents);
  return set;
}

type ConnectorEntry =
  | { id: ConnectorId; access: "available"; controller: ConnectorController }
  | { id: ConnectorId; access: "hidden" | "unsupported" | "loading" };

export interface ConnectorRegistry {
  entries: () => readonly ConnectorEntry[];
  get: (id: ConnectorId) => ConnectorEntry;
  available: () => readonly ConnectorController[];
  reload: () => void;
  canManage: () => boolean;
}

export function createConnectorRegistry(server: () => ServerSummary | undefined, set: ConnectorSet): ConnectorRegistry {
  const entries = createMemo((): readonly ConnectorEntry[] => {
    const current = server();
    return CONNECTOR_IDS.map((id): ConnectorEntry => {
      if (!current) return { id, access: "hidden" };
      const access = "available";
      const controller = set[id];
      if (controller?.available()) return { id, access, controller };
      return { id, access: controller && !controller.ready() ? "loading" : "unsupported" };
    });
  });
  const reachable = () => {
    if (!server()) return [];
    return CONNECTOR_IDS.flatMap((id) => {
      const controller = set[id];
      return controller ? [controller] : [];
    });
  };
  const reload = () =>
    untrack(() => {
      for (const controller of reachable()) controller.reload();
    });
  const available = createMemo(
    () => entries().flatMap((entry) => (entry.access === "available" ? [entry.controller] : [])),
    {
      equals: (before, after) => before.length === after.length && before.every((item, index) => item === after[index]),
    },
  );
  createEffect(
    createMemo(() => {
      const id = server()?.id;
      return id ? `${id}:${reachable().map((controller) => controller.id)}` : undefined;
    }),
    (key) => {
      if (key) reload();
    },
  );
  return {
    entries,
    get: (id) => entries().find((entry) => entry.id === id) ?? { id, access: "hidden" },
    available,
    reload,
    canManage: () => server() !== undefined,
  };
}
