import type {
  BillingMail,
  BillingMailProblem,
  BillingOverview,
  BillingPayment,
  BillingPaymentSource,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Badge, Button, ClipboardPaste, IconButton, Pencil, Plus, Trash2 } from "@marion/ui";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { BillingSection, createBillingWork } from "./BillingNotes";
import { billingDate, billingServiceLabels } from "./billing-format";
import { usageCost } from "./usage-format";

const FIRST_PAYMENTS = 12;
const FIRST_MAILS = 5;

const PAYMENT_SOURCES = {
  receipt: "billing.payments.receipt",
  pasted: "billing.payments.pasted",
  typed: "billing.payments.typed",
} as const satisfies Record<BillingPaymentSource, AppTextKey>;

const MAIL_PROBLEMS = {
  amount: "billing.mails.amount",
  currency: "billing.mails.currency",
  service: "billing.mails.service",
  sender: "billing.mails.sender",
  unproven: "billing.mails.unproven",
} as const satisfies Record<BillingMailProblem, AppTextKey>;

function BillingPaymentRow(props: { payment: BillingPayment; onEdit: () => void; onRemove: () => void }) {
  const text = useText();
  const { t } = text;
  const names = () => ({
    service: t(billingServiceLabels[props.payment.service]),
    date: billingDate(props.payment.date, text),
  });
  return (
    <li class="billing-row">
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{names().service}</strong>
          <span>{names().date}</span>
        </p>
        <Show when={props.payment.note || props.payment.taxUsd !== null}>
          <p class="billing-row-line">
            <Show when={props.payment.note}>{(note) => <span>{note()}</span>}</Show>
            <Show when={props.payment.taxUsd !== null}>
              <span>{t("billing.payments.tax", { tax: usageCost(props.payment.taxUsd, text) })}</span>
            </Show>
          </p>
        </Show>
      </div>
      <span class="billing-row-side">
        <Badge variant={props.payment.source === "receipt" ? "secondary" : "outline"}>
          {t(PAYMENT_SOURCES[props.payment.source])}
        </Badge>
        <span class="billing-row-amount">{usageCost(props.payment.amountUsd, text)}</span>
        <span class="billing-row-actions">
          <IconButton
            label={t("billing.payments.editOf", names())}
            variant="ghost"
            size="icon-sm"
            onClick={() => props.onEdit()}
          >
            <Pencil />
          </IconButton>
          <IconButton
            label={t("billing.payments.deleteOf", names())}
            variant="ghost"
            size="icon-sm"
            onClick={() => props.onRemove()}
          >
            <Trash2 />
          </IconButton>
        </span>
      </span>
    </li>
  );
}

function BillingShowMore(props: { hidden: number; onShow: () => void }) {
  const { t } = useText();
  return (
    <Show when={props.hidden > 0}>
      <Button variant="ghost" size="sm" type="button" onClick={() => props.onShow()}>
        {t("billing.showMore", { count: props.hidden })}
      </Button>
    </Show>
  );
}

export function BillingPayments(props: {
  overview: BillingOverview;
  onAdd: () => void;
  onPaste: () => void;
  onEdit: (payment: BillingPayment) => void;
  onRemove: (payment: BillingPayment) => void;
}) {
  const { t } = useText();
  const [showAll, setShowAll] = createSignal(false);
  const payments = () => (showAll() ? props.overview.payments : props.overview.payments.slice(0, FIRST_PAYMENTS));
  return (
    <BillingSection
      title={t("billing.payments.title")}
      actions={
        <>
          <Button variant="outline" size="sm" type="button" onClick={() => props.onPaste()}>
            <ClipboardPaste aria-hidden="true" />
            {t("billing.payments.paste")}
          </Button>
          <Button variant="outline" size="sm" type="button" onClick={() => props.onAdd()}>
            <Plus aria-hidden="true" />
            {t("billing.payments.add")}
          </Button>
        </>
      }
    >
      <Show
        when={props.overview.payments.length > 0}
        fallback={<p class="billing-row-line">{t("billing.payments.empty")}</p>}
      >
        <ul class="billing-rows">
          <For each={payments()} keyed={(payment) => payment.id}>
            {(payment) => (
              <BillingPaymentRow
                payment={payment()}
                onEdit={() => props.onEdit(payment())}
                onRemove={() => props.onRemove(payment())}
              />
            )}
          </For>
        </ul>
        <BillingShowMore hidden={props.overview.payments.length - payments().length} onShow={() => setShowAll(true)} />
      </Show>
    </BillingSection>
  );
}

function BillingMailRow(props: { mail: BillingMail; onAdd: () => void; onIgnore: () => Promise<void> }) {
  const text = useText();
  const { t } = text;
  const work = createBillingWork();
  return (
    <li class="billing-row">
      <div class="billing-row-text">
        <p class="billing-row-title">
          <strong>{props.mail.subject || t("billing.mails.noSubject")}</strong>
          <span>{billingDate(props.mail.date, text)}</span>
        </p>
        <p class="billing-row-line">
          <span>{t("billing.mails.from", { from: props.mail.from, account: props.mail.account })}</span>
        </p>
        <p class="billing-row-line">
          <span>{t(MAIL_PROBLEMS[props.mail.problem])}</span>
        </p>
        <Show when={work.state.failure}>
          {(message) => (
            <p class="ui-field-error" role="alert">
              {message()}
            </p>
          )}
        </Show>
      </div>
      <span class="billing-row-side">
        <Button
          variant="ghost"
          size="sm"
          type="button"
          loading={work.state.busy}
          aria-label={t("billing.mails.ignoreOf", { subject: props.mail.subject })}
          onClick={() => void work.run(props.onIgnore)}
        >
          {t("billing.mails.ignore")}
        </Button>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={work.state.busy}
          aria-label={t("billing.mails.addOf", { subject: props.mail.subject })}
          onClick={() => props.onAdd()}
        >
          {t("billing.payments.add")}
        </Button>
      </span>
    </li>
  );
}

export function BillingMails(props: {
  mails: BillingMail[];
  onAdd: (mail: BillingMail) => void;
  onIgnore: (id: string) => Promise<void>;
}) {
  const { t } = useText();
  const [showAll, setShowAll] = createSignal(false);
  const mails = () => (showAll() ? props.mails : props.mails.slice(0, FIRST_MAILS));
  return (
    <Show when={props.mails.length > 0}>
      <BillingSection title={t("billing.mails.title")}>
        <ul class="billing-rows">
          <For each={mails()} keyed={(mail) => mail.id}>
            {(mail) => (
              <BillingMailRow
                mail={mail()}
                onAdd={() => props.onAdd(mail())}
                onIgnore={() => props.onIgnore(mail().id)}
              />
            )}
          </For>
        </ul>
        <BillingShowMore hidden={props.mails.length - mails().length} onShow={() => setShowAll(true)} />
      </BillingSection>
    </Show>
  );
}
