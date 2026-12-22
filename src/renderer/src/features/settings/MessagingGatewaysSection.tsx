import {
  type ClientAgentSummary,
  GATEWAY_LIMITS,
  GATEWAY_PLAIN_FIELDS,
  GATEWAY_PLATFORMS,
  GATEWAY_SECRET_FIELDS,
  type GatewayErrorReason,
  type GatewayPlatform,
  type GatewaySenderKind,
  type GatewayState,
  type GatewayView,
  isOutsideChatProvider,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsSection,
  SwitchField,
} from "@marion/ui";
import { createStore, For, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { SettingsLoadError } from "./SettingsLoadError";
import { settingsPort } from "./settings-port";
import { loadWhileSettingsTabActive } from "./settings-tab-load";

const NO_AGENT = "none";

const PLATFORM_TEXT = {
  telegram: {
    title: "settings.connections.messaging.telegram.title",
    description: "settings.connections.messaging.telegram.description",
    steps: "settings.connections.messaging.telegram.steps",
  },
  slack: {
    title: "settings.connections.messaging.slack.title",
    description: "settings.connections.messaging.slack.description",
    steps: "settings.connections.messaging.slack.steps",
  },
  discord: {
    title: "settings.connections.messaging.discord.title",
    description: "settings.connections.messaging.discord.description",
    steps: "settings.connections.messaging.discord.steps",
  },
  imessage: {
    title: "settings.connections.messaging.imessage.title",
    description: "settings.connections.messaging.imessage.description",
    steps: "settings.connections.messaging.imessage.steps",
  },
  email: {
    title: "settings.connections.messaging.email.title",
    description: "settings.connections.messaging.email.description",
    steps: "settings.connections.messaging.email.steps",
  },
} as const satisfies Record<GatewayPlatform, { title: AppTextKey; description: AppTextKey; steps: AppTextKey }>;

const FIELD_TEXT: Readonly<Record<string, AppTextKey>> = {
  botToken: "settings.connections.messaging.field.botToken",
  appToken: "settings.connections.messaging.field.appToken",
  password: "settings.connections.messaging.field.password",
  host: "settings.connections.messaging.field.host",
  port: "settings.connections.messaging.field.port",
  user: "settings.connections.messaging.field.user",
  mailbox: "settings.connections.messaging.field.mailbox",
  authServer: "settings.connections.messaging.field.authServer",
};

const STATE_TEXT = {
  off: "settings.connections.messaging.state.off",
  "not-set-up": "settings.connections.messaging.state.notSetUp",
  connecting: "settings.connections.messaging.state.connecting",
  connected: "settings.connections.messaging.state.connected",
  reconnecting: "settings.connections.messaging.state.reconnecting",
  error: "settings.connections.messaging.state.error",
  "needs-access": "settings.connections.messaging.state.needsAccess",
  paused: "settings.connections.messaging.state.paused",
} as const satisfies Record<GatewayState, AppTextKey>;

const REASON_TEXT = {
  token: "settings.connections.messaging.reason.token",
  intent: "settings.connections.messaging.reason.intent",
  conflict: "settings.connections.messaging.reason.conflict",
  network: "settings.connections.messaging.reason.network",
  access: "settings.connections.messaging.reason.access",
  rate: "settings.connections.messaging.reason.rate",
  server: "settings.connections.messaging.reason.server",
  refused: "settings.connections.messaging.reason.refused",
  mailbox: "settings.connections.messaging.reason.mailbox",
  target: "settings.connections.messaging.reason.target",
  provider: "settings.connections.messaging.reason.provider",
} as const satisfies Record<GatewayErrorReason, AppTextKey>;

interface Draft {
  values: Record<string, string>;
  senderId: string;
  senderName: string;
  senderKind: GatewaySenderKind;
  test: string | null;
}

interface SectionState {
  views: GatewayView[];
  agents: ClientAgentSummary[];
  open: Partial<Record<GatewayPlatform, boolean>>;
  drafts: Partial<Record<GatewayPlatform, Draft>>;
  busy: boolean;
}

const emptyDraft = (): Draft => ({ values: {}, senderId: "", senderName: "", senderKind: "contact", test: null });

export function MessagingGatewaysSection(props: {
  onError: (message: string | null) => void;
  selectMount?: HTMLElement | undefined;
}) {
  const i18n = useI18n();
  const [state, setState] = createStore<SectionState>({ views: [], agents: [], open: {}, drafts: {}, busy: false });

  const gateways = loadWhileSettingsTabActive({
    read: () => Promise.all([settingsPort().messagingGateways.list(), settingsPort().agent.listAgents()]),
    show: ([views, agents]) =>
      setState((draft) => {
        draft.views = views;
        draft.agents = agents;
      }),
    follow: (changed) =>
      settingsPort().messagingGateways.onChanged((views) => {
        setState((draft) => {
          draft.views = views;
        });
        changed();
      }),
    failed: () => i18n.t("settings.connections.messaging.loadFailed"),
  });

  const draft = (platform: GatewayPlatform): Draft => state.drafts[platform] ?? emptyDraft();
  const editDraft = (platform: GatewayPlatform, change: Partial<Draft>) =>
    setState((next) => {
      next.drafts[platform] = { ...draft(platform), ...change };
    });

  async function run<T>(action: () => Promise<T>, after?: (result: T) => void): Promise<void> {
    setState((next) => {
      next.busy = true;
    });
    try {
      const result = await action();
      after?.(result);
      props.onError(null);
    } catch (failure) {
      props.onError(failure instanceof Error ? failure.message : i18n.t("settings.connections.messaging.saveFailed"));
    } finally {
      setState((next) => {
        next.busy = false;
      });
    }
  }

  const keep = (views: GatewayView[]) =>
    setState((next) => {
      next.views = views;
    });

  function saveSetup(view: GatewayView): Promise<void> {
    const values = draft(view.platform).values;
    const secrets = Object.fromEntries(
      GATEWAY_SECRET_FIELDS[view.platform].flatMap((key) => (values[key]?.trim() ? [[key, values[key] ?? ""]] : [])),
    );
    const fields = Object.fromEntries(
      GATEWAY_PLAIN_FIELDS[view.platform].map((key) => [key, values[key] ?? view.fields[key] ?? ""]),
    );
    return run(
      () => settingsPort().messagingGateways.save({ platform: view.platform, secrets, fields }),
      (views) => {
        keep(views);
        editDraft(view.platform, { values: {} });
      },
    );
  }

  function allow(view: GatewayView, id: string, name: string, kind: GatewaySenderKind): Promise<void> {
    return run(
      () =>
        settingsPort().messagingGateways.allow({
          platform: view.platform,
          id,
          name,
          kind,
          mode: view.sendsAnswers ? "reply" : "read",
        }),
      (views) => {
        keep(views);
        editDraft(view.platform, { senderId: "", senderName: "" });
      },
    );
  }

  const stateLine = (view: GatewayView) => {
    const base = i18n.t(STATE_TEXT[view.state]);
    const reason = view.reason ? i18n.t(REASON_TEXT[view.reason]) : "";
    const account = view.state === "connected" && view.accountName ? ` · ${view.accountName}` : "";
    return `${base}${account}${reason ? ` ${reason}` : ""}`;
  };

  const kindName = (kind: GatewaySenderKind) =>
    i18n.t(
      kind === "group" ? "settings.connections.messaging.kindGroup" : "settings.connections.messaging.kindContact",
    );

  const agentOptions = (current: string | null) => [
    NO_AGENT,
    ...state.agents
      .filter((agent) => agent.id === current || isOutsideChatProvider(agent.provider))
      .map((agent) => agent.id),
  ];

  const agentName = (id: string) =>
    id === NO_AGENT
      ? i18n.t("settings.connections.messaging.agentNone")
      : (state.agents.find((agent) => agent.id === id)?.name ?? id);

  return (
    <SettingsSection title={i18n.t("settings.connections.messaging.title")}>
      <ItemGroup class="settings-modal-card">
        <Item data-settings-row="settings.connections.messaging.title" class="settings-modal-row">
          <ItemContent>
            <ItemDescription>{i18n.t("settings.connections.messaging.description")}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
      <Show when={gateways.error()}>
        {(message) => <SettingsLoadError message={message()} onRetry={gateways.retry} />}
      </Show>
      <For each={GATEWAY_PLATFORMS}>
        {(platform) => {
          const text = PLATFORM_TEXT[platform];
          const open = () => state.open[platform] ?? false;
          return (
            <Show when={state.views.find((candidate) => candidate.platform === platform)}>
              {(view) => (
                <ItemGroup class="settings-modal-card">
                  <SwitchField
                    class="settings-modal-row"
                    checked={view().enabled}
                    disabled={state.busy}
                    onChange={(enabled) =>
                      void run(() => settingsPort().messagingGateways.save({ platform: platform, enabled }), keep)
                    }
                    label={i18n.t(text.title)}
                    description={i18n.t(text.description)}
                  />
                  <Item class="settings-modal-row">
                    <ItemContent>
                      <ItemDescription role="status">{stateLine(view())}</ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        aria-expanded={open() ? "true" : "false"}
                        aria-label={i18n.t(
                          open()
                            ? "settings.connections.messaging.hideSetupLabel"
                            : "settings.connections.messaging.showSetupLabel",
                          { app: i18n.t(text.title) },
                        )}
                        onClick={() =>
                          setState((next) => {
                            next.open[platform] = !open();
                          })
                        }
                      >
                        {i18n.t(
                          open()
                            ? "settings.connections.messaging.hideSetup"
                            : "settings.connections.messaging.showSetup",
                        )}
                      </Button>
                    </ItemActions>
                  </Item>
                  <Show when={open()}>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{i18n.t("settings.connections.messaging.stepsTitle")}</ItemTitle>
                        <ItemDescription class="settings-modal-steps">{i18n.t(text.steps)}</ItemDescription>
                      </ItemContent>
                    </Item>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemDescription>
                          {i18n.t(
                            view().sendsAnswers
                              ? "settings.connections.messaging.textOnly"
                              : "settings.connections.messaging.readOnly",
                          )}
                        </ItemDescription>
                      </ItemContent>
                    </Item>
                    <Show when={GATEWAY_SECRET_FIELDS[platform].length + GATEWAY_PLAIN_FIELDS[platform].length > 0}>
                      <Item class="settings-modal-row">
                        <ItemContent>
                          <For each={[...GATEWAY_PLAIN_FIELDS[platform], ...GATEWAY_SECRET_FIELDS[platform]]}>
                            {(key) => {
                              const secret = GATEWAY_SECRET_FIELDS[platform].includes(key);
                              const label = FIELD_TEXT[key] ?? "settings.connections.messaging.field.botToken";
                              return (
                                <label class="settings-modal-field">
                                  <span class="settings-modal-field-name">{i18n.t(label)}</span>
                                  <Input
                                    type={secret ? "password" : "text"}
                                    size="sm"
                                    autocomplete="off"
                                    spellcheck={false}
                                    maxlength={secret ? GATEWAY_LIMITS.secret : GATEWAY_LIMITS.field}
                                    aria-label={i18n.t("settings.connections.messaging.fieldLabel", {
                                      app: i18n.t(text.title),
                                      field: i18n.t(label),
                                    })}
                                    placeholder={
                                      secret && view().savedSecrets.includes(key)
                                        ? i18n.t("settings.connections.messaging.secretSaved")
                                        : undefined
                                    }
                                    value={draft(platform).values[key] ?? (secret ? "" : (view().fields[key] ?? ""))}
                                    disabled={state.busy}
                                    onValueChange={(value) =>
                                      editDraft(platform, { values: { ...draft(platform).values, [key]: value } })
                                    }
                                  />
                                </label>
                              );
                            }}
                          </For>
                        </ItemContent>
                        <ItemActions>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={state.busy}
                            aria-label={i18n.t("settings.connections.messaging.saveLabel", { app: i18n.t(text.title) })}
                            onClick={() => void saveSetup(view())}
                          >
                            {i18n.t("settings.connections.messaging.save")}
                          </Button>
                        </ItemActions>
                      </Item>
                    </Show>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{i18n.t("settings.connections.messaging.agentTitle")}</ItemTitle>
                        <ItemDescription>{i18n.t("settings.connections.messaging.agentDescription")}</ItemDescription>
                        <ItemDescription>{i18n.t("settings.connections.messaging.agentProviders")}</ItemDescription>
                      </ItemContent>
                      <ItemActions>
                        <Select<string>
                          class="settings-modal-select"
                          options={agentOptions(view().agentId)}
                          value={view().agentId ?? NO_AGENT}
                          disabled={state.busy}
                          onChange={(next) => {
                            if (!next) return;
                            void run(
                              () =>
                                settingsPort().messagingGateways.save({
                                  platform: platform,
                                  agentId: next === NO_AGENT ? null : next,
                                }),
                              keep,
                            );
                          }}
                          placement="bottom-end"
                          sameWidth={false}
                          itemComponent={(item) => (
                            <SelectItem item={item.item}>{agentName(item.item.rawValue)}</SelectItem>
                          )}
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label={i18n.t("settings.connections.messaging.agentLabel", {
                              app: i18n.t(text.title),
                            })}
                          >
                            <SelectValue<string>>
                              {(select) => agentName(select.selectedOption() ?? NO_AGENT)}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent mount={props.selectMount} />
                        </Select>
                      </ItemActions>
                    </Item>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{i18n.t("settings.connections.messaging.allowedTitle")}</ItemTitle>
                        <ItemDescription>{i18n.t("settings.connections.messaging.allowedDescription")}</ItemDescription>
                      </ItemContent>
                    </Item>
                    <For each={view().allowed}>
                      {(sender) => (
                        <Item class="settings-modal-row">
                          <ItemContent>
                            <ItemTitle>{sender.name}</ItemTitle>
                            <ItemDescription>
                              {i18n.t(
                                sender.kind === "group"
                                  ? "settings.connections.messaging.senderGroup"
                                  : "settings.connections.messaging.senderContact",
                                { id: sender.id },
                              )}
                            </ItemDescription>
                          </ItemContent>
                          <ItemActions>
                            <Button
                              variant="outline"
                              size="sm"
                              type="button"
                              disabled={state.busy}
                              aria-label={i18n.t("settings.connections.messaging.removeSenderLabel", {
                                name: sender.name,
                              })}
                              onClick={() =>
                                void run(
                                  () =>
                                    settingsPort().messagingGateways.removeSender({
                                      platform: platform,
                                      id: sender.id,
                                    }),
                                  keep,
                                )
                              }
                            >
                              {i18n.t("settings.connections.messaging.removeSender")}
                            </Button>
                          </ItemActions>
                        </Item>
                      )}
                    </For>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <Input
                          size="sm"
                          autocomplete="off"
                          spellcheck={false}
                          maxlength={GATEWAY_LIMITS.senderId}
                          aria-label={i18n.t("settings.connections.messaging.fieldLabel", {
                            app: i18n.t(text.title),
                            field: i18n.t("settings.connections.messaging.senderId"),
                          })}
                          placeholder={i18n.t("settings.connections.messaging.senderId")}
                          value={draft(platform).senderId}
                          disabled={state.busy}
                          onValueChange={(senderId) => editDraft(platform, { senderId })}
                        />
                        <Input
                          size="sm"
                          autocomplete="off"
                          maxlength={GATEWAY_LIMITS.senderName}
                          aria-label={i18n.t("settings.connections.messaging.fieldLabel", {
                            app: i18n.t(text.title),
                            field: i18n.t("settings.connections.messaging.senderName"),
                          })}
                          placeholder={i18n.t("settings.connections.messaging.senderName")}
                          value={draft(platform).senderName}
                          disabled={state.busy}
                          onValueChange={(senderName) => editDraft(platform, { senderName })}
                        />
                      </ItemContent>
                      <ItemActions>
                        <Show when={platform !== "email" && platform !== "imessage"}>
                          <Select<GatewaySenderKind>
                            class="settings-modal-select"
                            options={["contact", "group"]}
                            value={draft(platform).senderKind}
                            disabled={state.busy}
                            onChange={(senderKind) => senderKind && editDraft(platform, { senderKind })}
                            placement="bottom-end"
                            sameWidth={false}
                            itemComponent={(item) => (
                              <SelectItem item={item.item}>{kindName(item.item.rawValue)}</SelectItem>
                            )}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label={i18n.t("settings.connections.messaging.fieldLabel", {
                                app: i18n.t(text.title),
                                field: i18n.t("settings.connections.messaging.senderKind"),
                              })}
                            >
                              <SelectValue<GatewaySenderKind>>
                                {(select) => kindName(select.selectedOption() ?? "contact")}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent mount={props.selectMount} />
                          </Select>
                        </Show>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          disabled={state.busy || !draft(platform).senderId.trim()}
                          aria-label={i18n.t("settings.connections.messaging.allowLabel", { app: i18n.t(text.title) })}
                          onClick={() =>
                            void allow(
                              view(),
                              draft(platform).senderId.trim(),
                              draft(platform).senderName.trim(),
                              draft(platform).senderKind,
                            )
                          }
                        >
                          {i18n.t("settings.connections.messaging.allow")}
                        </Button>
                      </ItemActions>
                    </Item>
                    <For each={view().blocked}>
                      {(blocked) => (
                        <Item class="settings-modal-row">
                          <ItemContent>
                            <ItemDescription>
                              {i18n.t(
                                blocked.reason === "unverified"
                                  ? "settings.connections.messaging.blockedUnverifiedLine"
                                  : "settings.connections.messaging.blockedLine",
                                { name: blocked.name, id: blocked.id, count: blocked.attempts },
                              )}
                            </ItemDescription>
                          </ItemContent>
                          <Show when={blocked.reason === null}>
                            <ItemActions>
                              <Button
                                variant="outline"
                                size="sm"
                                type="button"
                                disabled={state.busy}
                                aria-label={i18n.t("settings.connections.messaging.allowBlockedLabel", {
                                  name: blocked.name,
                                })}
                                onClick={() => void allow(view(), blocked.id, blocked.name, "contact")}
                              >
                                {i18n.t("settings.connections.messaging.allow")}
                              </Button>
                            </ItemActions>
                          </Show>
                        </Item>
                      )}
                    </For>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <Show when={draft(platform).test}>
                          {(line) => <ItemDescription role="status">{line()}</ItemDescription>}
                        </Show>
                      </ItemContent>
                      <ItemActions>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          disabled={state.busy}
                          aria-label={i18n.t("settings.connections.messaging.testLabel", { app: i18n.t(text.title) })}
                          onClick={() =>
                            void run(
                              () => settingsPort().messagingGateways.test(platform),
                              (result) =>
                                editDraft(platform, {
                                  test: result.ok
                                    ? i18n.t("settings.connections.messaging.testPassed", {
                                        name: result.accountName ?? i18n.t(text.title),
                                      })
                                    : i18n.t(REASON_TEXT[result.reason ?? "network"]),
                                }),
                            )
                          }
                        >
                          {i18n.t("settings.connections.messaging.test")}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          disabled={state.busy}
                          aria-label={i18n.t("settings.connections.messaging.forgetLabel", { app: i18n.t(text.title) })}
                          onClick={() => void run(() => settingsPort().messagingGateways.forget(platform), keep)}
                        >
                          {i18n.t("settings.connections.messaging.forget")}
                        </Button>
                      </ItemActions>
                    </Item>
                  </Show>
                </ItemGroup>
              )}
            </Show>
          );
        }}
      </For>
    </SettingsSection>
  );
}
