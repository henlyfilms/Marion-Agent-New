import { Button } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { CrmLoad, CrmViewModel } from "./crm-state";

export function LoadedOr(props: { crm: CrmViewModel; load: CrmLoad; children: JSX.Element }) {
  const { t } = useText();
  return (
    <Show when={props.load !== "ready"} fallback={props.children}>
      <Show
        when={props.load === "failed"}
        fallback={
          <p class="crm-empty crm-muted" role="status">
            {t("crm.customer.loading")}
          </p>
        }
      >
        <div class="crm-empty" role="alert">
          <h2>{props.crm.failure()}</h2>
          <Button size="sm" variant="secondary" onClick={() => props.crm.retry()}>
            {t("common.tryAgain")}
          </Button>
        </div>
      </Show>
    </Show>
  );
}
