import type { BillingApiCredit, BillingOverview, BillingPayment, BillingPlan } from "@marion/contracts/ipc";
import { ConfirmDialog } from "@marion/ui";
import { createSignal, Show } from "solid-js";
import { useText } from "../../text";
import { BillingCloud, BillingMonths } from "./BillingCloud";
import { BillingConnections } from "./BillingConnections";
import { BillingCredits, type BillingKeyTarget } from "./BillingCredits";
import {
  BillingBalanceDialog,
  BillingKeyDialog,
  BillingPasteDialog,
  BillingPaymentDialog,
  type BillingPaymentDraft,
  BillingPlanDialog,
  mailPaymentDraft,
  newBillingPayment,
  paymentDraftOf,
  warningPaymentDraft,
} from "./BillingDialogs";
import { createBillingWork } from "./BillingNotes";
import { BillingMails, BillingPayments } from "./BillingPayments";
import { BillingPlans } from "./BillingPlans";
import { BillingTotals, BillingWarnings } from "./BillingSummary";
import {
  type BillingAccount,
  type BillingActions,
  type BillingAgent,
  type BillingLinks,
  billingDate,
  billingServiceLabels,
  currentBillingDay,
} from "./billing-format";
import { usageCost } from "./usage-format";

export type { BillingAccount, BillingActions, BillingAgent, BillingLinks } from "./billing-format";

type OpenDialog =
  | { kind: "plan"; plan: BillingPlan }
  | { kind: "payment"; draft: BillingPaymentDraft }
  | { kind: "paste" }
  | { kind: "balance"; credit: BillingApiCredit }
  | { kind: "key"; target: BillingKeyTarget };

export function BillingView(props: {
  overview: BillingOverview;
  agents: readonly BillingAgent[] | null;
  refreshing: boolean;
  actions: BillingActions;
  links: BillingLinks;
  account: BillingAccount | null;
  revealPayments: boolean;
  onAccount: (account: BillingAccount | null) => void;
  onPaymentsRevealed: () => void;
}) {
  const text = useText();
  const { t } = text;
  const [dialog, setDialog] = createSignal<OpenDialog | null>(null);
  const [removed, setRemoved] = createSignal<BillingPayment | null>(null);
  const removal = createBillingWork();
  const today = () => currentBillingDay(props.overview.today);
  const refresh = () => void props.actions.refresh();
  const close = () => setDialog(null);
  const savePayment = (draft: BillingPaymentDraft): Parameters<typeof BillingPaymentDialog>[0]["onSave"] => {
    const { id, mailId } = draft;
    if (id !== null) return (service, payment) => props.actions.editPayment({ id, service, ...payment });
    return (service, payment) =>
      props.actions.addPayments({
        service,
        source: "typed",
        payments: [payment],
        ...(mailId === null ? {} : { mailId }),
      });
  };
  return (
    <div class="billing-view">
      <BillingTotals overview={props.overview} refreshing={props.refreshing} links={props.links} />
      <BillingWarnings
        warnings={props.overview.warnings}
        onAdd={(warning) => {
          const draft = warningPaymentDraft(warning, today());
          if (draft) setDialog({ kind: "payment", draft });
        }}
      />
      <BillingPlans
        overview={props.overview}
        refreshing={props.refreshing}
        onEdit={(plan) => setDialog({ kind: "plan", plan })}
        onRefresh={refresh}
        onSignIn={props.links.openProviders}
      />
      <BillingCredits
        overview={props.overview}
        refreshing={props.refreshing}
        onBalance={(credit) => setDialog({ kind: "balance", credit })}
        onKey={(target) => setDialog({ kind: "key", target })}
        onRefresh={refresh}
      />
      <BillingCloud overview={props.overview} refreshing={props.refreshing} onRefresh={refresh} />
      <BillingPayments
        overview={props.overview}
        account={props.account}
        reveal={props.revealPayments}
        onAccount={props.onAccount}
        onRevealed={props.onPaymentsRevealed}
        onAdd={() => setDialog({ kind: "payment", draft: newBillingPayment(today()) })}
        onPaste={() => setDialog({ kind: "paste" })}
        onEdit={(payment) => setDialog({ kind: "payment", draft: paymentDraftOf(payment) })}
        onRemove={(payment) => {
          removal.clear();
          setRemoved(payment);
        }}
      />
      <BillingMails
        mails={props.overview.receipts.unread}
        onAdd={(mail) => setDialog({ kind: "payment", draft: mailPaymentDraft(mail) })}
        onIgnore={props.actions.ignoreMail}
      />
      <BillingMonths overview={props.overview} />
      <BillingConnections
        overview={props.overview}
        agents={props.agents}
        refreshing={props.refreshing}
        links={props.links}
        onAgent={props.actions.setAgent}
        onRefresh={refresh}
      />
      <Show when={dialog()} keyed>
        {(open) => {
          switch (open.kind) {
            case "plan":
              return (
                <BillingPlanDialog plan={open.plan} today={today()} onSave={props.actions.savePlan} onClose={close} />
              );
            case "payment":
              return (
                <BillingPaymentDialog
                  draft={open.draft}
                  today={today()}
                  onSave={savePayment(open.draft)}
                  onClose={close}
                />
              );
            case "paste":
              return <BillingPasteDialog today={today()} onSave={props.actions.addPayments} onClose={close} />;
            case "balance":
              return (
                <BillingBalanceDialog
                  credit={open.credit}
                  onSave={props.actions.saveBalance}
                  onOpenUrl={props.links.openUrl}
                  onClose={close}
                />
              );
            case "key":
              return (
                <BillingKeyDialog
                  target={open.target}
                  onSave={props.actions.saveKey}
                  onOpenUrl={props.links.openUrl}
                  onClose={close}
                />
              );
          }
        }}
      </Show>
      <ConfirmDialog
        open={removed() !== null}
        title={t("billing.payments.deleteTitle")}
        description={
          <Show when={removed()}>
            {(payment) =>
              t(payment().source === "life" ? "billing.payments.deleteLifeBody" : "billing.payments.deleteBody", {
                service: t(billingServiceLabels[payment().service]),
                date: billingDate(payment().date, text),
                amount: usageCost(payment().amountUsd, text),
              })
            }
          </Show>
        }
        error={removal.state.failure ?? undefined}
        confirmLabel={t("common.delete")}
        onCancel={() => setRemoved(null)}
        onConfirm={async () => {
          const payment = removed();
          if (payment && (await removal.run(() => props.actions.removePayment(payment.id)))) setRemoved(null);
        }}
      />
    </div>
  );
}
