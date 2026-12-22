import {
  BILLING_INTERVALS,
  BILLING_LIMITS,
  BILLING_SERVICES,
  type BillingAddPaymentsInput,
  type BillingPayment,
  type BillingPaymentInput,
  type BillingPlan,
  type BillingPlanInput,
  type BillingPlanProvider,
  type BillingService,
  isBillingDay,
  parseBillingHistory,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Dialog, Field, IconButton, Input, NativeSelect, Textarea, X } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show, snapshot, untrack } from "solid-js";
import { useText } from "../../text";
import { usageCost } from "./usage-format";

export const billingServiceLabels = {
  claude: "billing.service.claude",
  chatgpt: "billing.service.chatgpt",
  google: "billing.service.google",
  colab: "billing.service.colab",
  modal: "billing.service.modal",
  other: "billing.service.other",
} as const satisfies Record<BillingService, AppTextKey>;

const LISTED_PLANS: Readonly<Record<BillingPlanProvider, readonly { name: string; priceUsd: number }[]>> = {
  claude: [
    { name: "Pro", priceUsd: 20 },
    { name: "Max 5x", priceUsd: 100 },
    { name: "Max 20x", priceUsd: 200 },
  ],
  chatgpt: [
    { name: "Go", priceUsd: 8 },
    { name: "Plus", priceUsd: 20 },
    { name: "Pro 5x", priceUsd: 100 },
    { name: "Pro 20x", priceUsd: 200 },
  ],
  google: [
    { name: "AI Plus", priceUsd: 7.99 },
    { name: "AI Pro", priceUsd: 19.99 },
    { name: "AI Ultra 5x", priceUsd: 100 },
    { name: "AI Ultra 20x", priceUsd: 200 },
  ],
};

function readAmount(value: string): number | null {
  const text = value.trim().replace(/^\$/u, "").replaceAll(",", "");
  if (!/^\d+(?:\.\d+)?$/u.test(text)) return null;
  const amount = Number(text);
  return amount <= BILLING_LIMITS.amountUsd ? Math.round(amount * 100) / 100 : null;
}

function BillingDialog(props: {
  title: string;
  saveLabel: string;
  saveDisabled?: boolean;
  onSave: () => Promise<void> | null;
  onClose: () => void;
  children: JSX.Element;
}) {
  const { t, errorMessage } = useText();
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const save = async () => {
    if (saving()) return;
    const work = props.onSave();
    if (work === null) return;
    setSaving(true);
    setFailure(null);
    try {
      await work;
      props.onClose();
    } catch (error) {
      setFailure(errorMessage(error, t("billing.form.saveFailed")));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !saving()) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay class="ui-confirm-dialog-overlay">
          <Dialog.Content as="section" class="ui-confirm-dialog billing-dialog">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <header class="billing-dialog-header">
                <Dialog.Title as="h2">{props.title}</Dialog.Title>
                <IconButton label={t("common.close")} variant="ghost" type="button" onClick={() => props.onClose()}>
                  <X />
                </IconButton>
              </header>
              {props.children}
              <Show when={failure()}>
                {(message) => (
                  <p class="ui-field-error" role="alert">
                    {message()}
                  </p>
                )}
              </Show>
              <footer class="billing-dialog-footer">
                <Button variant="ghost" type="button" disabled={saving()} onClick={() => props.onClose()}>
                  {t("common.cancel")}
                </Button>
                <Button type="submit" disabled={saving() || props.saveDisabled === true}>
                  {props.saveLabel}
                </Button>
              </footer>
            </form>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function BillingPlanDialog(props: {
  plan: BillingPlan;
  onSave: (input: BillingPlanInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useText();
  const plan = untrack(() => snapshot(props.plan));
  const [name, setName] = createSignal(plan.choice?.name ?? "");
  const [price, setPrice] = createSignal(plan.choice?.priceUsd?.toString() ?? "");
  const [interval, setInterval] = createSignal(plan.interval);
  const [nextDate, setNextDate] = createSignal(plan.choice?.nextDate ?? "");
  const [checked, setChecked] = createSignal(false);
  const listed = LISTED_PLANS[plan.provider];
  const names = [...new Set([...listed.map((entry) => entry.name), ...(plan.choice?.name ? [plan.choice.name] : [])])];
  const priceWrong = () => price().trim() !== "" && readAmount(price()) === null;
  const dateWrong = () => nextDate() !== "" && !isBillingDay(nextDate());
  return (
    <BillingDialog
      title={t("billing.form.planTitle", { service: t(billingServiceLabels[plan.provider]) })}
      saveLabel={t("common.save")}
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        if (priceWrong() || dateWrong()) return null;
        return props.onSave({
          provider: plan.provider,
          name: name() || null,
          priceUsd: price().trim() === "" ? null : readAmount(price()),
          interval: interval(),
          nextDate: nextDate() || null,
        });
      }}
    >
      <Field label={t("billing.form.plan")}>
        <NativeSelect
          value={name()}
          onChange={(event) => {
            const next = event.currentTarget.value;
            setName(next);
            setPrice(listed.find((entry) => entry.name === next)?.priceUsd.toString() ?? "");
          }}
        >
          <option value="">
            {plan.detected.name
              ? t("billing.form.automaticOf", { name: plan.detected.name })
              : t("billing.form.automatic")}
          </option>
          <For each={names}>{(option) => <option value={option}>{option}</option>}</For>
        </NativeSelect>
      </Field>
      <div class="billing-dialog-pair">
        <Field
          label={t("billing.form.price")}
          description={t("billing.form.priceHint")}
          error={checked() && priceWrong() ? t("billing.form.invalidAmount") : undefined}
        >
          <Input
            inputmode="decimal"
            autocomplete="off"
            placeholder={plan.detected.priceUsd?.toString() ?? ""}
            value={price()}
            onValueChange={setPrice}
          />
        </Field>
        <Field label={t("billing.form.interval")}>
          <NativeSelect
            value={interval()}
            onChange={(event) => {
              const next = BILLING_INTERVALS.find((option) => option === event.currentTarget.value);
              if (next) setInterval(next);
            }}
          >
            <option value="month">{t("billing.form.month")}</option>
            <option value="year">{t("billing.form.year")}</option>
          </NativeSelect>
        </Field>
      </div>
      <Show when={plan.dateSource !== "provider"}>
        <Field
          label={t("billing.form.nextDate")}
          description={t("billing.form.nextDateHint")}
          error={checked() && dateWrong() ? t("billing.form.invalidDate") : undefined}
        >
          <Input type="date" value={nextDate()} onValueChange={setNextDate} />
        </Field>
      </Show>
    </BillingDialog>
  );
}

export interface BillingPaymentDraft {
  id: string | null;
  service: BillingService;
  date: string;
  amountUsd: number | null;
  note: string;
}

export function ownBillingPayment(payment: BillingPayment): boolean {
  return !payment.id.includes(":");
}

export function billingPaymentDraft(payment: BillingPayment): BillingPaymentDraft {
  return {
    id: ownBillingPayment(payment) ? payment.id : null,
    service: payment.service,
    date: payment.date,
    amountUsd: payment.amountUsd,
    note: payment.note,
  };
}

export function BillingPaymentDialog(props: {
  draft: BillingPaymentDraft;
  onSave: (draft: { id: string | null; service: BillingService; payment: BillingPaymentInput }) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useText();
  const draft = untrack(() => snapshot(props.draft));
  const [service, setService] = createSignal(draft.service);
  const [date, setDate] = createSignal(draft.date);
  const [amount, setAmount] = createSignal(draft.amountUsd?.toString() ?? "");
  const [note, setNote] = createSignal(draft.note);
  const [checked, setChecked] = createSignal(false);
  const wrongDate = () => !isBillingDay(date());
  return (
    <BillingDialog
      title={t("billing.form.paymentTitle")}
      saveLabel={t("common.save")}
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        const amountUsd = readAmount(amount());
        if (amountUsd === null || wrongDate()) return null;
        return props.onSave({
          id: draft.id,
          service: service(),
          payment: { date: date(), amountUsd, note: note().trim() },
        });
      }}
    >
      <BillingServiceField value={service()} onChange={setService} />
      <div class="billing-dialog-pair">
        <Field
          label={t("billing.form.date")}
          error={checked() && wrongDate() ? t("billing.form.invalidDate") : undefined}
        >
          <Input type="date" value={date()} onValueChange={setDate} />
        </Field>
        <Field
          label={t("billing.form.amount")}
          description={t("billing.form.amountHint")}
          error={checked() && readAmount(amount()) === null ? t("billing.form.invalidAmount") : undefined}
        >
          <Input inputmode="decimal" autocomplete="off" value={amount()} onValueChange={setAmount} />
        </Field>
      </div>
      <Field label={t("billing.form.note")}>
        <Input autocomplete="off" maxlength={BILLING_LIMITS.note} value={note()} onValueChange={setNote} />
      </Field>
    </BillingDialog>
  );
}

function BillingServiceField(props: { value: BillingService; onChange: (service: BillingService) => void }) {
  const { t } = useText();
  return (
    <Field label={t("billing.form.service")}>
      <NativeSelect
        value={props.value}
        onChange={(event) => {
          const next = BILLING_SERVICES.find((option) => option === event.currentTarget.value);
          if (next) props.onChange(next);
        }}
      >
        <For each={BILLING_SERVICES}>
          {(option) => <option value={option}>{t(billingServiceLabels[option])}</option>}
        </For>
      </NativeSelect>
    </Field>
  );
}

export function BillingPasteDialog(props: {
  onSave: (input: BillingAddPaymentsInput) => Promise<void>;
  onClose: () => void;
}) {
  const text = useText();
  const { t } = text;
  const [service, setService] = createSignal<BillingService>("claude");
  const [history, setHistory] = createSignal("");
  const parsed = createMemo(() => parseBillingHistory(history(), service()));
  const payments = () => parsed().payments.slice(0, BILLING_LIMITS.paymentsPerRequest);
  const total = () => payments().reduce((sum, payment) => sum + payment.amountUsd, 0);
  return (
    <BillingDialog
      title={t("billing.form.pasteTitle")}
      saveLabel={t("billing.form.historyAdd", { count: payments().length })}
      saveDisabled={payments().length === 0}
      onClose={props.onClose}
      onSave={() => (payments().length === 0 ? null : props.onSave({ service: service(), payments: payments() }))}
    >
      <BillingServiceField value={service()} onChange={setService} />
      <Field label={t("billing.form.history")} description={t("billing.form.historyHint")}>
        <Textarea
          rows={8}
          class="billing-dialog-history"
          maxlength={BILLING_LIMITS.pastedText}
          value={history()}
          onValueChange={setHistory}
        />
      </Field>
      <Show when={history().trim() !== ""}>
        <p class="billing-dialog-found" role="status">
          {payments().length === 0
            ? t("billing.form.historyNone")
            : t("billing.form.historyFound", { count: payments().length, total: usageCost(total(), text) })}
          <Show when={parsed().skipped > 0}>
            <span>{t("billing.form.historySkipped", { count: parsed().skipped })}</span>
          </Show>
        </p>
      </Show>
    </BillingDialog>
  );
}
