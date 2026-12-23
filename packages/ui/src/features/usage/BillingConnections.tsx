import type { BillingLifeState, BillingMailState, BillingOverview } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, CreditCard, Mail, SwitchField } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { BillingRetryButton, BillingSection, createBillingWork } from "./BillingNotes";
import { BillingLifeButton } from "./BillingSummary";
import type { BillingAgent, BillingLinks } from "./billing-format";

const RECEIPT_NOTES = {
  "not-set-up": "billing.receipts.notSetUp",
  refused: "billing.receipts.refused",
  failed: "billing.receipts.failed",
  unread: "billing.state.unread",
} as const satisfies Record<Exclude<BillingMailState, "ready">, AppTextKey>;

const LIFE_NOTES = {
  "not-set-up": "billing.life.notSetUp",
  "needs-update": "billing.life.needsUpdate",
  refused: "billing.life.refused",
  failed: "billing.life.failed",
  unread: "billing.state.unread",
} as const satisfies Record<Exclude<BillingLifeState, "ready">, AppTextKey>;

function BillingReadTime(props: { readAt: string | null }) {
  const { t, format } = useText();
  return (
    <Show when={props.readAt}>
      {(readAt) => (
        <p class="billing-row-line">
          {t("billing.state.readOn", {
            date: format.date(new Date(readAt()), {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
            }),
          })}
        </p>
      )}
    </Show>
  );
}

function BillingLifeRow(props: {
  overview: BillingOverview;
  refreshing: boolean;
  links: BillingLinks;
  onRefresh: () => void;
}) {
  const { t } = useText();
  const note = () => {
    const { state, found } = props.overview.life;
    if (state === "ready") return found === 0 ? t("billing.life.empty") : t("billing.life.counts", { count: found });
    return state === "unread" && props.refreshing ? null : t(LIFE_NOTES[state]);
  };
  return (
    <div class="billing-row">
      <CreditCard class="billing-row-icon" aria-hidden="true" />
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{t("billing.life.title")}</strong>
        </p>
        <BillingReadTime readAt={props.overview.life.readAt} />
        <Show when={note()}>
          {(line) => (
            <p class="billing-row-line">
              <span>{line()}</span>
              <Show when={props.overview.life.state === "failed" || props.overview.life.state === "needs-update"}>
                <BillingRetryButton
                  service={t("billing.life.title")}
                  refreshing={props.refreshing}
                  onRefresh={props.onRefresh}
                />
              </Show>
            </p>
          )}
        </Show>
      </div>
      <span class="billing-row-side">
        <BillingLifeButton overview={props.overview} links={props.links} variant="outline" />
      </span>
    </div>
  );
}

function BillingReceiptsRow(props: {
  overview: BillingOverview;
  refreshing: boolean;
  links: BillingLinks;
  onRefresh: () => void;
}) {
  const { t, format } = useText();
  const receipts = () => props.overview.receipts;
  const note = (): AppTextKey | null => {
    const { state, inboxOnly, missed } = receipts();
    if (state === "ready" && inboxOnly) return "billing.receipts.inboxOnly";
    if (state === "ready" && missed) return "billing.receipts.missed";
    return state === "ready" || (state === "unread" && props.refreshing) ? null : RECEIPT_NOTES[state];
  };
  const openLabel = (): AppTextKey => {
    if (receipts().state === "not-set-up") return "billing.receipts.connect";
    return receipts().state === "refused" ? "billing.receipts.fix" : "billing.receipts.open";
  };
  return (
    <div class="billing-row">
      <Mail class="billing-row-icon" aria-hidden="true" />
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{t("billing.receipts.title")}</strong>
          <Show when={receipts().accounts.length > 0}>
            <span class="billing-accounts">{format.list(receipts().accounts)}</span>
          </Show>
        </p>
        <BillingReadTime readAt={receipts().readAt} />
        <Show when={note()}>
          {(key) => (
            <p class="billing-row-line">
              <span>{t(key())}</span>
              <Show when={receipts().state === "failed"}>
                <BillingRetryButton
                  service={t("billing.receipts.title")}
                  refreshing={props.refreshing}
                  onRefresh={props.onRefresh}
                />
              </Show>
            </p>
          )}
        </Show>
      </div>
      <Show when={props.links.openGmail}>
        {(open) => (
          <span class="billing-row-side">
            <Button variant="outline" size="sm" type="button" onClick={() => open()()}>
              {t(openLabel())}
            </Button>
          </span>
        )}
      </Show>
    </div>
  );
}

function BillingAgentSwitch(props: {
  agent: BillingAgent;
  enabled: boolean;
  onChange: (enabled: boolean) => Promise<void>;
}) {
  const work = createBillingWork();
  return (
    <li>
      <SwitchField
        size="sm"
        label={props.agent.name}
        checked={props.enabled}
        disabled={work.state.busy}
        onChange={(enabled: boolean) => void work.run(() => props.onChange(enabled))}
      />
      <Show when={work.state.failure}>
        {(message) => (
          <p class="ui-field-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
    </li>
  );
}

export function BillingConnections(props: {
  overview: BillingOverview;
  agents: readonly BillingAgent[] | null;
  refreshing: boolean;
  links: BillingLinks;
  onAgent: (agentId: string, enabled: boolean) => Promise<void>;
  onRefresh: () => void;
}) {
  const { t } = useText();
  return (
    <BillingSection title={t("billing.connections.title")}>
      <BillingLifeRow
        overview={props.overview}
        refreshing={props.refreshing}
        links={props.links}
        onRefresh={props.onRefresh}
      />
      <BillingReceiptsRow
        overview={props.overview}
        refreshing={props.refreshing}
        links={props.links}
        onRefresh={props.onRefresh}
      />
      <div class="billing-agents">
        <p class="billing-row-title">
          <strong>{t("billing.agents.title")}</strong>
        </p>
        <p class="billing-row-line">{t("billing.agents.hint")}</p>
        <Show
          when={(props.agents?.length ?? 0) > 0}
          fallback={
            <Show when={!(props.agents === null && props.refreshing)}>
              <p class="billing-row-line">
                {t(props.agents === null ? "billing.agents.failed" : "billing.agents.empty")}
              </p>
            </Show>
          }
        >
          <ul class="billing-agent-list" aria-label={t("billing.agents.title")}>
            <For each={props.agents ?? []} keyed={(agent) => agent.id}>
              {(agent) => (
                <BillingAgentSwitch
                  agent={agent()}
                  enabled={props.overview.agentIds.includes(agent().id)}
                  onChange={(enabled) => props.onAgent(agent().id, enabled)}
                />
              )}
            </For>
          </ul>
        </Show>
      </div>
    </BillingSection>
  );
}
