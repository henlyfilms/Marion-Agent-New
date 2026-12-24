import {
  BILLING_INTERVALS,
  BILLING_LIMITS,
  BILLING_PLAN_NAMES,
  BILLING_SERVICES,
  type BillingAddPaymentsInput,
  type BillingApiCredit,
  type BillingBalanceInput,
  type BillingKeyInput,
  type BillingKeyProvider,
  type BillingMail,
  type BillingPayment,
  type BillingPaymentInput,
  type BillingPlan,
  type BillingPlanInput,
  type BillingService,
  type BillingWarning,
  isBillingDay,
  isFarBillingDate,
  parseBillingHistory,
  readBillingAmount,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Dialog, ExternalLink, Field, IconButton, Input, NativeSelect, Textarea, X } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, For, Show, snapshot, untrack } from "solid-js";
import { useText } from "../../text";
import type { BillingKeyTarget } from "./BillingCredits";
import { createBillingWork } from "./BillingNotes";
import { BILLING_BALANCE_PAGES, billingDate, billingServiceLabels } from "./billing-format";
import { usageCost } from "./usage-format";

function readAmount(value: string): number | null {
  return readBillingAmount(value.trim().replace(/^\$\s*/u, ""));
}

function readPaidAmount(value: string): number | null {
  const text = value.trim();
  const refund = /^[-−]\s*|^\$\s*[-−]\s*/u;
  const amount = readAmount(text.replace(refund, ""));
  return amount !== null && amount > 0 && refund.test(text) ? -amount : amount;
}

function BillingDialog(props: {
  title: string;
  saveLabel: string;
  saveDisabled?: boolean;
  onSave: () => Promise<void> | null;
  other?: { label: string; run: () => Promise<void> } | undefined;
  onClose: () => void;
  children: JSX.Element;
}) {
  const { t } = useText();
  const work = createBillingWork();
  const saving = () => work.state.busy;
  const finish = async (run: () => Promise<void>) => {
    if (await work.run(run)) props.onClose();
  };
  const save = () => {
    if (saving()) return;
    const started = props.onSave();
    if (started !== null) void finish(() => started);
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
              novalidate
              onSubmit={(event) => {
                event.preventDefault();
                save();
              }}
            >
              <header class="billing-dialog-header">
                <Dialog.Title as="h2">{props.title}</Dialog.Title>
                <IconButton
                  label={t("common.close")}
                  variant="ghost"
                  type="button"
                  disabled={saving()}
                  onClick={() => props.onClose()}
                >
                  <X />
                </IconButton>
              </header>
              {props.children}
              <Show when={work.state.failure}>
                {(message) => (
                  <p class="ui-field-error" role="alert">
                    {message()}
                  </p>
                )}
              </Show>
              <footer class="billing-dialog-footer">
                <Show when={props.other}>
                  {(other) => (
                    <Button
                      class="billing-dialog-other"
                      variant="destructive-ghost"
                      type="button"
                      disabled={saving()}
                      onClick={() => void finish(other().run)}
                    >
                      {other().label}
                    </Button>
                  )}
                </Show>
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

type PlanSelection = "automatic" | "other" | `name:${string}`;

function planSelection(plan: BillingPlan): PlanSelection {
  const name = plan.choice?.name ?? null;
  if (name === null) return "automatic";
  return BILLING_PLAN_NAMES[plan.provider].includes(name) ? `name:${name}` : "other";
}

export function BillingPlanDialog(props: {
  plan: BillingPlan;
  today: string;
  onSave: (input: BillingPlanInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useText();
  const plan = untrack(() => snapshot(props.plan));
  const options = [
    { value: "automatic", label: null },
    ...BILLING_PLAN_NAMES[plan.provider].map((name) => ({ value: `name:${name}` as const, label: name })),
    { value: "other", label: null },
  ] as const satisfies readonly { value: PlanSelection; label: string | null }[];
  const [selection, setSelection] = createSignal<PlanSelection>(planSelection(plan));
  const [otherName, setOtherName] = createSignal(planSelection(plan) === "other" ? (plan.choice?.name ?? "") : "");
  const [price, setPrice] = createSignal(plan.choice?.priceUsd?.toString() ?? "");
  const [interval, setInterval] = createSignal(plan.interval);
  const [nextDate, setNextDate] = createSignal(plan.choice?.nextDate ?? "");
  const [checked, setChecked] = createSignal(false);
  const name = () => {
    if (selection() === "automatic") return null;
    return selection() === "other" ? otherName().trim() : selection().slice("name:".length);
  };
  const optionLabel = (option: (typeof options)[number]) => {
    if (option.label !== null) return option.label;
    if (option.value === "other") return t("billing.form.otherPlan");
    return plan.detectedName ? t("billing.form.automaticOf", { name: plan.detectedName }) : t("billing.form.automatic");
  };
  const priceWrong = () => price().trim() !== "" && readAmount(price()) === null;
  const dateWrong = () => nextDate() !== "" && !isBillingDay(nextDate());
  const dateFar = () => isBillingDay(nextDate()) && isFarBillingDate(nextDate(), interval(), props.today);
  return (
    <BillingDialog
      title={t("billing.form.planTitle", { service: t(billingServiceLabels[plan.provider]) })}
      saveLabel={t("common.save")}
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        if (name() === "" || priceWrong() || dateWrong() || dateFar()) return null;
        return props.onSave({
          provider: plan.provider,
          name: name(),
          priceUsd: price().trim() === "" ? null : readAmount(price()),
          interval: interval(),
          nextDate: nextDate() || null,
        });
      }}
    >
      <Field label={t("billing.form.plan")}>
        <NativeSelect
          value={selection()}
          onChange={(event) => {
            const next = options.find((option) => option.value === event.currentTarget.value);
            if (!next || next.value === selection()) return;
            setSelection(next.value);
            setPrice("");
          }}
        >
          <For each={options}>{(option) => <option value={option.value}>{optionLabel(option)}</option>}</For>
        </NativeSelect>
      </Field>
      <Show when={selection() === "other"}>
        <Field
          label={t("billing.form.planName")}
          error={checked() && name() === "" ? t("billing.form.invalidPlanName") : undefined}
        >
          <Input autocomplete="off" maxlength={BILLING_LIMITS.name} value={otherName()} onValueChange={setOtherName} />
        </Field>
      </Show>
      <div class="billing-dialog-pair">
        <Field
          label={t("billing.form.price")}
          description={t(interval() === "year" ? "billing.form.priceHintYear" : "billing.form.priceHint")}
          error={checked() && priceWrong() ? t("billing.form.invalidAmount") : undefined}
        >
          <Input inputmode="decimal" autocomplete="off" value={price()} onValueChange={setPrice} />
        </Field>
        <Field label={t("billing.form.interval")}>
          <NativeSelect
            value={interval()}
            onChange={(event) => {
              const next = BILLING_INTERVALS.find((option) => option === event.currentTarget.value);
              if (!next || next === interval()) return;
              setInterval(next);
              setPrice("");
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
          error={
            checked() && dateWrong()
              ? t("billing.form.invalidDate")
              : checked() && dateFar()
                ? t("billing.form.farDate")
                : undefined
          }
        >
          <Input type="date" value={nextDate()} onValueChange={setNextDate} />
        </Field>
      </Show>
    </BillingDialog>
  );
}

export interface BillingPaymentDraft {
  id: string | null;
  mailId: string | null;
  isLife: boolean;
  service: BillingService;
  date: string;
  amountUsd: number | null;
  note: string;
}

export function newBillingPayment(today: string): BillingPaymentDraft {
  return { id: null, mailId: null, isLife: false, service: "claude", date: today, amountUsd: null, note: "" };
}

export function warningPaymentDraft(warning: BillingWarning, today: string): BillingPaymentDraft | null {
  const draft = newBillingPayment(today);
  if (warning.kind === "price-check")
    return { ...draft, service: warning.provider, date: warning.date ?? today, note: warning.plan };
  if (warning.kind === "not-counted")
    return { ...draft, service: warning.provider, date: "", amountUsd: warning.amountUsd, note: warning.name };
  return null;
}

export function paymentDraftOf(payment: BillingPayment): BillingPaymentDraft {
  const { id, service, date, amountUsd, note, source } = payment;
  return { id, mailId: null, isLife: source === "life", service, date, amountUsd, note };
}

export function mailPaymentDraft(mail: BillingMail): BillingPaymentDraft {
  return {
    id: null,
    mailId: mail.id,
    isLife: false,
    service: mail.service ?? "other",
    date: mail.date,
    amountUsd: mail.amountUsd,
    note: "",
  };
}

export function BillingPaymentDialog(props: {
  draft: BillingPaymentDraft;
  today: string;
  onSave: (service: BillingService, payment: BillingPaymentInput) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useText();
  const draft = untrack(() => snapshot(props.draft));
  const [service, setService] = createSignal(draft.service);
  const [date, setDate] = createSignal(draft.date);
  const [amount, setAmount] = createSignal(draft.amountUsd?.toString() ?? "");
  const [note, setNote] = createSignal(draft.note);
  const [checked, setChecked] = createSignal(false);
  const wrongDate = () => !isBillingDay(date()) || date() > props.today;
  return (
    <BillingDialog
      title={t("billing.form.paymentTitle")}
      saveLabel={t("common.save")}
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        const amountUsd = readPaidAmount(amount());
        if (amountUsd === null || wrongDate()) return null;
        return props.onSave(service(), { date: date(), amountUsd, note: note().trim() });
      }}
    >
      <Show when={draft.isLife}>
        <p class="billing-row-line">{t("billing.form.lifeHint")}</p>
      </Show>
      <BillingServiceField value={service()} onChange={setService} />
      <div class="billing-dialog-pair">
        <Field
          label={t("billing.form.date")}
          error={checked() && wrongDate() ? t("billing.form.invalidPaidDate") : undefined}
        >
          <Input type="date" max={props.today} value={date()} onValueChange={setDate} />
        </Field>
        <Field
          label={t("billing.form.amount")}
          description={t("billing.form.amountHint")}
          error={checked() && readPaidAmount(amount()) === null ? t("billing.form.invalidPaidAmount") : undefined}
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
  today: string;
  onSave: (input: BillingAddPaymentsInput) => Promise<void>;
  onClose: () => void;
}) {
  const text = useText();
  const { t } = text;
  const [service, setService] = createSignal<BillingService>("claude");
  const [history, setHistory] = createSignal("");
  const parsed = createMemo(() => parseBillingHistory(history(), service(), props.today));
  const payments = () => parsed().payments.slice(0, BILLING_LIMITS.paymentsPerRequest);
  const total = () => payments().reduce((sum, payment) => sum + payment.amountUsd, 0);
  return (
    <BillingDialog
      title={t("billing.form.pasteTitle")}
      saveLabel={t("billing.form.historyAdd", { count: payments().length })}
      saveDisabled={payments().length === 0}
      onClose={props.onClose}
      onSave={() =>
        payments().length === 0 ? null : props.onSave({ service: service(), source: "pasted", payments: payments() })
      }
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
        <Show when={payments().length > 0}>
          <ul class="billing-dialog-rows" aria-label={t("billing.form.historyRows")} tabindex="0">
            <For each={payments()}>
              {(payment) => (
                <li>
                  <span>{billingDate(payment.date, text)}</span>
                  <span>{usageCost(payment.amountUsd, text)}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </BillingDialog>
  );
}

export function BillingBalanceDialog(props: {
  credit: BillingApiCredit;
  onSave: (input: BillingBalanceInput) => Promise<void>;
  onOpenUrl: (url: string) => void;
  onClose: () => void;
}) {
  const { t } = useText();
  const credit = untrack(() => snapshot(props.credit));
  const [amount, setAmount] = createSignal("");
  const [checked, setChecked] = createSignal(false);
  const wrong = () => readAmount(amount()) === null;
  return (
    <BillingDialog
      title={t("billing.balance.title", { service: t(billingServiceLabels[credit.provider]) })}
      saveLabel={t("common.save")}
      other={
        credit.leftSource === "typed"
          ? {
              label: t("billing.balance.clear"),
              run: () => props.onSave({ provider: credit.provider, balanceUsd: null }),
            }
          : undefined
      }
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        const balanceUsd = readAmount(amount());
        return balanceUsd === null ? null : props.onSave({ provider: credit.provider, balanceUsd });
      }}
    >
      <Field
        label={t("billing.balance.amount")}
        description={t(BALANCE_HINTS[credit.provider])}
        error={checked() && wrong() ? t("billing.form.invalidAmount") : undefined}
      >
        <Input inputmode="decimal" autocomplete="off" value={amount()} onValueChange={setAmount} />
      </Field>
      <BillingPageLink
        label={t("billing.balance.open")}
        onOpen={() => props.onOpenUrl(BILLING_BALANCE_PAGES[credit.provider])}
      />
    </BillingDialog>
  );
}

const BALANCE_HINTS = {
  "claude-api": "billing.balance.claudeHint",
  "openai-api": "billing.balance.openaiHint",
  "gemini-api": "billing.balance.geminiHint",
} as const satisfies Record<BillingApiCredit["provider"], AppTextKey>;

function BillingPageLink(props: { label: string; onOpen: () => void }) {
  return (
    <Button class="billing-dialog-link" variant="outline" size="sm" type="button" onClick={() => props.onOpen()}>
      <ExternalLink aria-hidden="true" />
      {props.label}
    </Button>
  );
}

const KEY_GUIDES = {
  "claude-api": {
    steps: ["billing.key.claudeOrganization", "billing.key.claudeCreate", "billing.key.paste"],
    links: [
      { label: "billing.key.openOrganization", url: "https://platform.claude.com/settings/organization" },
      { label: "billing.key.openKeys", url: "https://platform.claude.com/keys/admin-keys" },
    ],
  },
  "openai-api": {
    steps: ["billing.key.openaiCreate", "billing.key.openaiAccess", "billing.key.paste"],
    links: [{ label: "billing.key.openKeys", url: "https://platform.openai.com/settings/organization/admin-keys" }],
  },
} as const satisfies Record<
  BillingKeyProvider,
  { steps: readonly AppTextKey[]; links: readonly { label: AppTextKey; url: string }[] }
>;

export function BillingKeyDialog(props: {
  target: BillingKeyTarget;
  onSave: (input: BillingKeyInput) => Promise<void>;
  onOpenUrl: (url: string) => void;
  onClose: () => void;
}) {
  const { t } = useText();
  const target = untrack(() => ({ ...props.target }));
  const guide = KEY_GUIDES[target.provider];
  const [key, setKey] = createSignal("");
  const [checked, setChecked] = createSignal(false);
  const save = async (value: string | null) => {
    await props.onSave({ provider: target.provider, key: value });
    setKey("");
  };
  return (
    <BillingDialog
      title={t("billing.key.title", { service: t(billingServiceLabels[target.provider]) })}
      saveLabel={t("common.save")}
      other={target.saved ? { label: t("billing.key.remove"), run: () => save(null) } : undefined}
      onClose={props.onClose}
      onSave={() => {
        setChecked(true);
        const value = key().trim();
        return value === "" ? null : save(value);
      }}
    >
      <ol class="billing-dialog-steps">
        <For each={guide.steps}>{(step) => <li>{t(step)}</li>}</For>
      </ol>
      <div class="billing-dialog-links">
        <For each={guide.links}>
          {(link) => <BillingPageLink label={t(link.label)} onOpen={() => props.onOpenUrl(link.url)} />}
        </For>
      </div>
      <Field
        label={t("billing.key.label")}
        description={t("billing.key.hint")}
        error={checked() && key().trim() === "" ? t("billing.key.empty") : undefined}
      >
        <Input
          type="password"
          autocomplete="off"
          spellcheck={false}
          maxlength={BILLING_LIMITS.key}
          value={key()}
          onValueChange={setKey}
        />
      </Field>
    </BillingDialog>
  );
}
