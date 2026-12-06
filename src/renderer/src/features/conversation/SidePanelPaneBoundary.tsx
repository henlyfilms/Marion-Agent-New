import { Button, LoaderCircle } from "@marion/ui";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { Errored, Loading, type ParentProps } from "solid-js";

function PaneStatus(props: ParentProps<{ role: "status" | "alert" }>): JSX.Element {
  const { t } = useText();
  return (
    <aside class="browser-panel side-panel-empty side-panel-pane-status" aria-label={t("conversation.sidePanel.label")}>
      <div class="side-panel-pane-status-body" role={props.role}>
        {props.children}
      </div>
    </aside>
  );
}

export function SidePanelPaneBoundary(props: ParentProps): JSX.Element {
  const { t } = useText();
  return (
    <Errored
      fallback={(_error, reset) => (
        <PaneStatus role="alert">
          <p>{t("conversation.sidePanel.paneFailed")}</p>
          <Button variant="outline" size="sm" type="button" onClick={() => reset()}>
            {t("conversation.sidePanel.retryPane")}
          </Button>
        </PaneStatus>
      )}
    >
      <Loading
        fallback={
          <PaneStatus role="status">
            <LoaderCircle class="browser-full-spin" aria-hidden="true" />
            <span>{t("conversation.sidePanel.loading")}</span>
          </PaneStatus>
        }
      >
        {props.children}
      </Loading>
    </Errored>
  );
}
