import {
  DISCONNECTED_BITWARDEN_CONNECTOR,
  DISCONNECTED_ONEPASSWORD_CONNECTOR,
  disconnectedPasswordManager,
  EMPTY_GMAIL_STATUS,
} from "@marion/contracts/ipc";
import type { ConnectorDetail } from "@marion/ui/features/connectors/ConnectorDetailPanel";
import { fn } from "storybook/test";
import type { ConnectorController } from "../src/features/connectors/connector-controller";
import type { ConnectorSet } from "../src/features/connectors/connector-registry";

export const STORY_CONNECTOR_DETAILS: readonly ConnectorDetail[] = [
  {
    id: "github",
    props: {
      status: {
        available: true,
        state: "connected",
        login: "octocat",
        avatarUrl: null,
        userCode: null,
        verificationUri: null,
        error: null,
      },
      busy: false,
      repositories: {
        repositories: [
          { fullName: "octocat/hello-world", private: false },
          { fullName: "octocat/private-notes", private: true },
        ],
        total: 2,
      },
      repositoriesError: null,
      onConnect: fn(),
      onCancel: fn(),
      onDisconnect: fn(),
      onOpenVerification: fn(),
      onOpenInstall: fn(),
    },
  },
  {
    id: "onepassword",
    props: {
      status: {
        ...DISCONNECTED_ONEPASSWORD_CONNECTOR,
        setup: { cli: "ready", cliVersion: "2.39.0", canInstall: true, appIntegration: true },
      },
      busy: false,
      onWatchSetup: fn(() => () => undefined),
      onCheckSetup: fn(),
      onInstallCli: fn(),
      onOpenApp: fn(),
      onConnect: fn(),
      onConnectWithToken: fn(),
      onCancel: fn(),
      onDisconnect: fn(),
    },
  },
  {
    id: "bitwarden",
    props: { status: DISCONNECTED_BITWARDEN_CONNECTOR, busy: false, onConnect: fn(), onDisconnect: fn() },
  },
  {
    id: "protonpass",
    props: {
      status: disconnectedPasswordManager("protonpass", ["browser", "key"]),
      busy: false,
      onConnect: fn(),
      onConnectWithKey: fn(),
      onSubmitExtraPassword: fn(),
      onCancel: fn(),
      onDisconnect: fn(),
      onOpenSignIn: fn(),
    },
  },
  {
    id: "gmail",
    props: {
      status: EMPTY_GMAIL_STATUS,
      agents: [
        { id: "agent-ada", name: "Ada", avatarSeed: "ada", avatarHue: 215, avatarUrl: null },
        { id: "agent-lin", name: "Lin", avatarSeed: "lin", avatarHue: 30, avatarUrl: null },
      ],
      busy: false,
      onConnect: fn(async () => null),
      onDisconnect: fn(),
      onCheck: fn(),
      onAgentAccess: fn(),
      onOpenUrl: fn(),
    },
  },
];

export const CONNECTED_CONNECTOR_DETAILS: readonly ConnectorDetail[] = STORY_CONNECTOR_DETAILS.map((detail) => {
  switch (detail.id) {
    case "onepassword":
      return {
        ...detail,
        props: {
          ...detail.props,
          status: {
            ...detail.props.status,
            state: "connected",
            vaultNames: ["Shared with Marion Agent"],
            loginCount: 3,
          },
        },
      };
    case "gmail":
      return {
        ...detail,
        props: {
          ...detail.props,
          status: {
            accounts: [
              {
                id: "gmail-1",
                address: "ada@gmail.com",
                state: "connected",
                checkedAt: "2026-12-22T09:30:00.000Z",
              },
              {
                id: "gmail-2",
                address: "ada.studio@gmail.com",
                state: "refused",
                checkedAt: "2026-12-22T09:31:00.000Z",
              },
            ],
            agentIds: ["agent-ada"],
          },
        },
      };
    case "bitwarden":
      return { ...detail, props: { ...detail.props, status: { ...detail.props.status, connected: true } } };
    case "protonpass":
      return {
        ...detail,
        props: {
          ...detail.props,
          status: {
            ...detail.props.status,
            state: "connected",
            vaultNames: ["Shared with Marion Agent"],
            loginCount: 12,
            expiresAt: Date.UTC(2027, 10, 5),
          },
        },
      };
    default:
      return detail;
  }
});

function storyConnector(detail: ConnectorDetail): ConnectorController {
  return {
    id: detail.id,
    ready: () => true,
    available: () => true,
    busy: () => false,
    detail,
    connect: detail.id === "github" || detail.id === "protonpass" ? detail.props.onConnect : undefined,
    reload: fn(),
    watch: () => () => undefined,
  };
}

export function storyConnectorSet(details: readonly ConnectorDetail[] = STORY_CONNECTOR_DETAILS): ConnectorSet {
  return Object.fromEntries(details.map((detail) => [detail.id, storyConnector(detail)]));
}
