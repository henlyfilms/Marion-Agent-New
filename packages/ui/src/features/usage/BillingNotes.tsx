import type { BillingReadState } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createStore, Show } from "solid-js";
import { useText } from "../../text";
import { billingDate, oldBillingRead } from "./billing-format";

const STATE_NOTES = {
  unread: "billing.state.unread",
  "signed-out": "billing.state.signedOut",
  failed: "billing.state.failed",
  "not-set-up": "billing.state.notSetUp",
} as const satisfies Record<Exclude<BillingReadState, "ready">, AppTextKey>;

export function BillingStateNote(props: {
  state: BillingReadState;
  service: string;
  refreshing: boolean;
  onRefresh: () => void;
  onSignIn?: (() => void) | undefined;
}) {
  const { t } = useText();
  const note = () => {
    if (props.state === "ready" || (props.state === "unread" && props.refreshing)) return null;
    return STATE_NOTES[props.state];
  };
  return (
    <Show when={note()}>
      {(key) => (
        <p class="billing-row-line">
          <span>{t(key())}</span>
          <Show when={props.state === "failed"}>
            <BillingRetryButton service={props.service} refreshing={props.refreshing} onRefresh={props.onRefresh} />
          </Show>
          <Show when={props.state === "signed-out" ? props.onSignIn : undefined}>
            {(signIn) => (
              <Button
                variant="outline"
                size="sm"
                type="button"
                aria-label={t("billing.state.signInOf", { service: props.service })}
                onClick={() => signIn()()}
              >
                {t("billing.state.signIn")}
              </Button>
            )}
          </Show>
        </p>
      )}
    </Show>
  );
}

export function BillingRetryButton(props: { service: string; refreshing: boolean; onRefresh: () => void }) {
  const { t } = useText();
  return (
    <Button
      variant="outline"
      size="sm"
      type="button"
      loading={props.refreshing}
      aria-label={t("billing.state.tryAgainOf", { service: props.service })}
      onClick={() => props.onRefresh()}
    >
      {t("common.tryAgain")}
    </Button>
  );
}

export function BillingReadDate(props: { readAt: string | null; today: string }) {
  const text = useText();
  return (
    <Show when={oldBillingRead(props.readAt, props.today)}>
      {(day) => <p class="billing-row-line">{text.t("billing.state.readOn", { date: billingDate(day(), text) })}</p>}
    </Show>
  );
}

export function BillingSection(props: {
  title: string;
  actions?: JSX.Element;
  children: JSX.Element;
  ref?: ((element: HTMLElement) => void) | undefined;
}) {
  return (
    <section class="billing-section" aria-label={props.title} ref={(element) => props.ref?.(element)}>
      <header class="billing-section-header">
        <h3>{props.title}</h3>
        {props.actions}
      </header>
      {props.children}
    </section>
  );
}

export function createBillingWork() {
  const { t, errorMessage } = useText();
  const [state, setState] = createStore<{ busy: boolean; failure: string | null }>({ busy: false, failure: null });
  let running = false;
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    if (running) return false;
    running = true;
    setState((draft) => {
      draft.busy = true;
      draft.failure = null;
    });
    let failure: string | null = null;
    try {
      await work();
    } catch (error) {
      failure = errorMessage(error, t("billing.form.saveFailed"));
    }
    running = false;
    setState((draft) => {
      draft.busy = false;
      draft.failure = failure;
    });
    return failure === null;
  };
  const clear = () =>
    setState((draft) => {
      draft.failure = null;
    });
  return { state, run, clear };
}
