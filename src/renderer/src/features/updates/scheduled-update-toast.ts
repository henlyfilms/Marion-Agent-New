import type { UpdateStatus } from "@marion/contracts/ipc";
import { toast } from "@marion/ui";
import { currentText } from "@marion/ui/text";
import { type Accessor, createEffect, onCleanup } from "solid-js";
import { actionToast } from "../../action-toast";

const TOAST_ID = "scheduled-app-update";

export function createScheduledUpdateToast(options: {
  status: Accessor<UpdateStatus>;
  cancel: () => Promise<void>;
}): void {
  createEffect(
    () => {
      const restart = options.status().scheduledRestart;
      return restart && options.status().phase !== "installing"
        ? { requestedBy: restart.requestedBy, mode: restart.mode }
        : null;
    },
    (restart) => {
      if (!restart) {
        toast.dismiss(TOAST_ID);
        return;
      }
      const { t } = currentText();
      const title =
        restart.requestedBy === null
          ? t("update.scheduled.automaticTitle")
          : t("update.scheduled.title", { name: restart.requestedBy });
      toast(title, {
        id: TOAST_ID,
        description: restart.mode === "now" ? t("update.scheduled.now") : t("update.scheduled.whenIdle"),
        duration: Number.POSITIVE_INFINITY,
        dismissible: false,
        action: {
          label: t("update.scheduled.cancel"),
          onClick: () => {
            options.cancel().catch((error: unknown) => {
              const text = currentText();
              actionToast.error(text.errorMessage(error, text.t("update.scheduled.cancelFailed")), {});
            });
          },
        },
      });
    },
  );
  onCleanup(() => toast.dismiss(TOAST_ID));
}
