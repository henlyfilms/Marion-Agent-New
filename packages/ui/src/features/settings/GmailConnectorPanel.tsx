import {
  GMAIL_LIMITS,
  type GmailAccount,
  type GmailAccountState,
  type GmailConnectInput,
  type GmailConnectorStatus,
  gmailAddress,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  ConfirmDialog,
  Field,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
  SettingsSection,
  Switch,
  Text,
} from "@marion/ui";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { ExternalLink } from "../../icons";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { GmailTile } from "./brand-marks";
import { type IntegrationAgent, IntegrationPage, type IntegrationPageSlots } from "./IntegrationLayout";
import { type VaultStatus, vaultHeader } from "./VaultParts";

const APP_PASSWORD_URL = "https://myaccount.google.com/apppasswords";

export interface GmailConnectorPanelProps extends IntegrationPageSlots {
  status: GmailConnectorStatus;
  agents: readonly IntegrationAgent[];
  busy: boolean;
  checking?: readonly string[] | undefined;
  onConnect: (input: GmailConnectInput) => Promise<string | null>;
  onDisconnect: (accountId: string) => void;
  onCheck: (accountId: string) => void;
  onAgentAccess: (agentId: string, allowed: boolean) => void;
  onOpenUrl: (url: string) => void;
  statusError?: string | null | undefined;
  onRetry?: (() => void) | undefined;
}

const ACCOUNT_STATE = {
  connected: "connector.gmail.stateConnected",
  refused: "connector.gmail.stateRefused",
  unreachable: "connector.gmail.stateUnreachable",
  "no-password": "connector.gmail.stateNoPassword",
  unread: "connector.gmail.stateUnread",
} as const satisfies Record<GmailAccountState, AppTextKey>;

const STEPS = [
  "connector.gmail.stepVerification",
  "connector.gmail.stepCreate",
  "connector.gmail.stepPaste",
] as const satisfies readonly AppTextKey[];

function needsPassword(account: GmailAccount): boolean {
  return account.state === "refused" || account.state === "no-password";
}

export function gmailStatus(props: Pick<GmailConnectorPanelProps, "status" | "statusError">): VaultStatus {
  const { accounts } = props.status;
  const attention = accounts.some((account) => needsPassword(account) || account.state === "unreachable");
  return vaultHeader(
    props.statusError,
    accounts.length === 0
      ? { status: "idle", label: "marketplace.app.notConnected" }
      : attention
        ? { status: "attention", label: "connector.gmail.attention" }
        : { status: "connected", label: "connector.gmail.connected" },
  );
}

export function GmailConnectorPanel(props: GmailConnectorPanelProps) {
  const { t } = useText();
  const header = () => gmailStatus(props);
  const full = () => props.status.accounts.length >= GMAIL_LIMITS.accounts;
  const repair = () => props.status.accounts.some(needsPassword);
  return (
    <IntegrationPage
      class="gmail-connector"
      logo={<GmailTile />}
      name={t("connector.gmail.title")}
      subtitle={t("connector.gmail.description")}
      status={header().status}
      statusLabel={t(header().label)}
      readError={props.statusError}
      onRetry={props.onRetry}
      tagline={props.tagline}
      intro={props.intro}
      details={props.details}
    >
      <Show when={!props.statusError}>
        <Show when={props.status.accounts.length > 0}>
          <SettingsSection title={t("connector.gmail.accounts")}>
            <ItemGroup class="settings-modal-card">
              <For each={props.status.accounts} keyed={(account) => account.id}>
                {(account) => (
                  <GmailAccountRow
                    account={account()}
                    busy={props.busy}
                    checking={props.checking?.includes(account().id) === true}
                    onCheck={props.onCheck}
                    onDisconnect={props.onDisconnect}
                  />
                )}
              </For>
            </ItemGroup>
          </SettingsSection>
        </Show>
        <Show when={full()}>
          <Text variant="caption" tone="muted">
            {t(repair() ? "connector.gmail.repair" : "connector.gmail.full", { limit: String(GMAIL_LIMITS.accounts) })}
          </Text>
        </Show>
        <Show when={!full() || repair()}>
          <GmailAccountForm busy={props.busy} onConnect={props.onConnect} onOpenUrl={props.onOpenUrl} />
        </Show>
        <GmailAgentAccess status={props.status} agents={props.agents} onAgentAccess={props.onAgentAccess} />
      </Show>
    </IntegrationPage>
  );
}

function GmailAccountRow(props: {
  account: GmailAccount;
  busy: boolean;
  checking: boolean;
  onCheck: (accountId: string) => void;
  onDisconnect: (accountId: string) => void;
}) {
  const { t, format } = useText();
  const [confirming, setConfirming] = createSignal(false);
  const address = () => props.account.address;
  const state = () => {
    const text = t(ACCOUNT_STATE[props.account.state]);
    const { checkedAt } = props.account;
    if (checkedAt === null) return text;
    const time = format.date(new Date(checkedAt), { dateStyle: "medium", timeStyle: "short" });
    return `${text} ${t("connector.gmail.checkedAt", { time })}`;
  };
  return (
    <Item class="settings-modal-row gmail-connector-account">
      <ItemContent>
        <ItemTitle>{address()}</ItemTitle>
        <ItemDescription>{state()}</ItemDescription>
        <Show when={props.account.inboxOnly}>
          <ItemDescription>{t("connector.gmail.inboxOnly")}</ItemDescription>
        </Show>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={props.busy}
          loading={props.checking}
          aria-label={t("connector.gmail.checkAccount", { address: address() })}
          onClick={() => props.onCheck(props.account.id)}
        >
          {t("connector.gmail.check")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive-ghost"
          disabled={props.busy}
          aria-label={t("connector.gmail.disconnectAccount", { address: address() })}
          onClick={() => setConfirming(true)}
        >
          {t("connector.gmail.disconnect")}
        </Button>
      </ItemActions>
      <ConfirmDialog
        open={confirming()}
        initialFocus="cancel"
        title={t("connector.gmail.disconnectAccount", { address: address() })}
        description={t("connector.gmail.disconnectSummary")}
        confirmLabel={t("connector.gmail.disconnect")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          props.onDisconnect(props.account.id);
        }}
      />
    </Item>
  );
}

function GmailAccountForm(props: {
  busy: boolean;
  onConnect: (input: GmailConnectInput) => Promise<string | null>;
  onOpenUrl: (url: string) => void;
}) {
  const { t } = useText();
  const [address, setAddress] = createSignal("");
  const [appPassword, setAppPassword] = createSignal("");
  const [connecting, setConnecting] = createSignal(false);
  const [addressError, setAddressError] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const ready = () => Boolean(address().trim() && appPassword().trim());
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!ready() || props.busy || connecting()) return;
    setError(null);
    setAddressError(null);
    if (gmailAddress(address()) === null) {
      setAddressError(t("error.connector.gmailAddressInvalid"));
      return;
    }
    setConnecting(true);
    const failure = await props.onConnect({ address: address().trim(), appPassword: appPassword() });
    setConnecting(false);
    if (failure !== null) {
      setError(failure);
      return;
    }
    setAddress("");
    setAppPassword("");
  };
  return (
    <SettingsSection title={t("connector.gmail.add")} description={t("connector.gmail.addDescription")}>
      <ItemGroup class="settings-modal-card">
        <div class="integration-card-body">
          <ol class="gmail-connector-steps">
            <For each={STEPS}>{(step) => <li>{t(step)}</li>}</For>
          </ol>
          <div class="gmail-connector-actions">
            <Button type="button" size="sm" variant="secondary" onClick={() => props.onOpenUrl(APP_PASSWORD_URL)}>
              {t("connector.gmail.openAppPasswords")}
              <ExternalLink aria-hidden="true" />
            </Button>
          </div>
          <form class="gmail-connector-form" novalidate onSubmit={(event) => void submit(event)}>
            <Field label={t("connector.gmail.address")} error={addressError() ?? undefined}>
              <Input
                type="email"
                size="sm"
                autocomplete="off"
                spellcheck={false}
                maxlength={GMAIL_LIMITS.address}
                value={address()}
                onInput={(event) => setAddress(event.currentTarget.value)}
              />
            </Field>
            <Field label={t("connector.gmail.appPassword")} error={error() ?? undefined}>
              <Input
                type="password"
                size="sm"
                autocomplete="off"
                spellcheck={false}
                maxlength={GMAIL_LIMITS.appPassword}
                value={appPassword()}
                onInput={(event) => setAppPassword(event.currentTarget.value)}
              />
            </Field>
            <div class="gmail-connector-actions">
              <Button type="submit" size="sm" loading={connecting()} disabled={!ready() || props.busy}>
                {t("connector.gmail.connect")}
              </Button>
            </div>
          </form>
        </div>
        <Text class="integration-card-note" variant="caption" tone="muted">
          {t("connector.gmail.accessNote")}
        </Text>
      </ItemGroup>
    </SettingsSection>
  );
}

function GmailAgentAccess(props: {
  status: GmailConnectorStatus;
  agents: readonly IntegrationAgent[];
  onAgentAccess: (agentId: string, allowed: boolean) => void;
}) {
  const { t } = useText();
  return (
    <SettingsSection title={t("connector.gmail.agents")} description={t("connector.gmail.agentsDescription")}>
      <Show
        when={props.agents.length > 0}
        fallback={
          <Text variant="caption" tone="muted">
            {t("connector.gmail.agentsEmpty")}
          </Text>
        }
      >
        <ItemGroup class="settings-modal-card">
          <For each={props.agents} keyed={(agent) => agent.id}>
            {(agent) => {
              const labelId = createUniqueId();
              return (
                <Item class="settings-modal-row">
                  <ItemMedia>
                    <span class="integrations-agent-face" data-size="md">
                      <AgentAvatar agent={agent()} motion="idle" />
                    </span>
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle id={labelId}>{agent().name}</ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Switch
                      aria-labelledby={labelId}
                      checked={props.status.agentIds.includes(agent().id)}
                      onChange={(allowed) => props.onAgentAccess(agent().id, allowed)}
                    />
                  </ItemActions>
                </Item>
              );
            }}
          </For>
        </ItemGroup>
      </Show>
    </SettingsSection>
  );
}
