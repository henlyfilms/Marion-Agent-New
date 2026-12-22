import { Match, Switch } from "solid-js";
import type { TextValue } from "../../text";
import {
  BitwardenConnectorPanel,
  type BitwardenConnectorPanelProps,
  bitwardenStatus,
} from "../settings/BitwardenConnectorPanel";
import { GITHUB_STATUS, GitHubConnectorPanel, type GitHubConnectorPanelProps } from "../settings/GitHubConnectorPanel";
import { GmailConnectorPanel, type GmailConnectorPanelProps, gmailStatus } from "../settings/GmailConnectorPanel";
import {
  type IntegrationAgent,
  type IntegrationPageSlots,
  type IntegrationStatus,
  UNKNOWN_STATUS,
} from "../settings/IntegrationLayout";
import {
  ONEPASSWORD_STATUS,
  OnePasswordConnectorPanel,
  type OnePasswordConnectorPanelProps,
} from "../settings/OnePasswordConnectorPanel";
import {
  ProtonPassConnectorPanel,
  type ProtonPassConnectorPanelProps,
  protonPassStatus,
} from "../settings/ProtonPassConnectorPanel";
export type ConnectorDetail =
  | { id: "github"; props: GitHubConnectorPanelProps }
  | { id: "onepassword"; props: OnePasswordConnectorPanelProps }
  | { id: "bitwarden"; props: BitwardenConnectorPanelProps }
  | { id: "protonpass"; props: ProtonPassConnectorPanelProps }
  | { id: "gmail"; props: GmailConnectorPanelProps };

export interface ConnectorSummary {
  status: IntegrationStatus;
  statusLabel: string;
  summary: string;
  agents?: IntegrationAgent[] | undefined;
}

function unknownSummary(t: TextValue["t"]): ConnectorSummary {
  return { status: UNKNOWN_STATUS.status, statusLabel: t(UNKNOWN_STATUS.label), summary: t("connector.readFailed") };
}

export function connectorSummary(detail: ConnectorDetail, t: TextValue["t"]): ConnectorSummary {
  switch (detail.id) {
    case "github": {
      const status = detail.props.status;
      const header = GITHUB_STATUS[status.state];
      const host = detail.props.hostName;
      return {
        status: header.status,
        statusLabel: t(header.label),
        summary:
          status.state === "connected"
            ? `@${status.login ?? ""}`
            : status.state === "expired"
              ? t("connector.github.expiredTitle")
              : host
                ? t("connector.github.descriptionHost", { host })
                : t("connector.github.description"),
      };
    }
    case "onepassword": {
      if (detail.props.statusError) return unknownSummary(t);
      const status = detail.props.status;
      const header = ONEPASSWORD_STATUS[status.state];
      const host = detail.props.hostName;
      return {
        status: header.status,
        statusLabel: t(header.label),
        summary:
          status.state === "connected" && status.loginCount !== null
            ? t("connector.onePassword.loginCount", { count: status.loginCount })
            : host
              ? t("connector.onePassword.descriptionHost", { host })
              : t("connector.onePassword.description"),
      };
    }
    case "bitwarden": {
      if (detail.props.statusError) return unknownSummary(t);
      const header = bitwardenStatus(detail.props);
      const host = detail.props.hostName;
      return {
        status: header.status,
        statusLabel: t(header.label),
        summary: host ? t("connector.bitwarden.descriptionHost", { host }) : t("connector.bitwarden.description"),
      };
    }
    case "protonpass": {
      if (detail.props.statusError) return unknownSummary(t);
      const status = detail.props.status;
      const header = protonPassStatus(detail.props);
      const host = detail.props.hostName;
      return {
        status: header.status,
        statusLabel: t(header.label),
        summary:
          header.status === "attention"
            ? t("connector.protonPass.expiredTitle")
            : status.state === "connected" && status.loginCount !== null
              ? t("connector.protonPass.loginCount", { count: status.loginCount })
              : host
                ? t("connector.protonPass.descriptionHost", { host })
                : t("connector.protonPass.description"),
      };
    }
    case "gmail": {
      if (detail.props.statusError) return unknownSummary(t);
      const { accounts, agentIds } = detail.props.status;
      const header = gmailStatus(detail.props);
      return {
        status: header.status,
        statusLabel: t(header.label),
        summary:
          accounts.length > 0
            ? accounts.map((account) => account.address).join(", ")
            : t("connector.gmail.description"),
        agents: detail.props.agents.filter((agent) => agentIds.includes(agent.id)),
      };
    }
  }
}

export function connectorDescription(detail: ConnectorDetail, t: TextValue["t"]): string {
  switch (detail.id) {
    case "github": {
      const host = detail.props.hostName;
      return host ? t("connector.github.descriptionHost", { host }) : t("connector.github.description");
    }
    case "onepassword": {
      const host = detail.props.hostName;
      return host ? t("connector.onePassword.descriptionHost", { host }) : t("connector.onePassword.description");
    }
    case "bitwarden": {
      const host = detail.props.hostName;
      return host ? t("connector.bitwarden.descriptionHost", { host }) : t("connector.bitwarden.description");
    }
    case "protonpass": {
      const host = detail.props.hostName;
      return host ? t("connector.protonPass.descriptionHost", { host }) : t("connector.protonPass.description");
    }
    case "gmail":
      return t("connector.gmail.description");
  }
}

export function ConnectorDetailPanel(props: { detail: ConnectorDetail } & IntegrationPageSlots) {
  const github = () => (props.detail.id === "github" ? props.detail : undefined);
  const onePassword = () => (props.detail.id === "onepassword" ? props.detail : undefined);
  const bitwarden = () => (props.detail.id === "bitwarden" ? props.detail : undefined);
  const gmail = () => (props.detail.id === "gmail" ? props.detail : undefined);
  const protonPass = () => (props.detail.id === "protonpass" ? props.detail : undefined);
  return (
    <Switch>
      <Match when={github()}>
        {(detail) => (
          <GitHubConnectorPanel
            {...detail().props}
            tagline={props.tagline}
            intro={props.intro}
            details={props.details}
          />
        )}
      </Match>
      <Match when={onePassword()}>
        {(detail) => (
          <OnePasswordConnectorPanel
            {...detail().props}
            tagline={props.tagline}
            intro={props.intro}
            details={props.details}
          />
        )}
      </Match>
      <Match when={bitwarden()}>
        {(detail) => (
          <BitwardenConnectorPanel
            {...detail().props}
            tagline={props.tagline}
            intro={props.intro}
            details={props.details}
          />
        )}
      </Match>
      <Match when={gmail()}>
        {(detail) => (
          <GmailConnectorPanel
            {...detail().props}
            tagline={props.tagline}
            intro={props.intro}
            details={props.details}
          />
        )}
      </Match>
      <Match when={protonPass()}>
        {(detail) => (
          <ProtonPassConnectorPanel
            {...detail().props}
            tagline={props.tagline}
            intro={props.intro}
            details={props.details}
          />
        )}
      </Match>
    </Switch>
  );
}
