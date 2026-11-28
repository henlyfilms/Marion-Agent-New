import { errorReference } from "@openbot/user-errors";
import type { ComponentProps, JSX } from "@solidjs/web";
import { omit, onSettled } from "solid-js";
import { Toaster as Sonner, type ExternalToast as SonnerExternalToast, toast as sonnerToast } from "solid-sonner";
import { documentColorScheme } from "./document-color-scheme";
import { ErrorReference } from "./error-reference";
import { CircleCheck, Info, LoaderCircle, OctagonX, TriangleAlert } from "./icons";
import { currentText } from "./text";
import { cx } from "./utils";

export type ToasterProps = ComponentProps<typeof Sonner> & {
  hidden?: boolean;
};
export type ExternalToast = SonnerExternalToast & {
  error?: unknown;
  fallback?: string;
};
function outcomeToast(kind: "error" | "warning") {
  return (message: Parameters<typeof sonnerToast>[0], options?: ExternalToast) => {
    const { error, fallback, ...data } = options ?? {};
    if (error !== undefined) data.description = withReference(error, data.description, fallback);
    return sonnerToast[kind](message, data);
  };
}
function withReference(
  error: unknown,
  description: SonnerExternalToast["description"],
  fallback: string | undefined,
): SonnerExternalToast["description"] {
  const reference = errorReference(error);
  const text = description ?? (fallback === undefined ? undefined : currentText().errorMessage(error, fallback));
  if (!reference) return text;
  return () => (
    <>
      {typeof text === "function" ? text() : text}
      <ErrorReference reference={reference} />
    </>
  );
}

export const toast = Object.assign((...args: Parameters<typeof sonnerToast>) => sonnerToast(...args), sonnerToast, {
  error: outcomeToast("error"),
  warning: outcomeToast("warning"),
});

export const TOAST_DURATION = 6_000;

export function Toaster(props: ToasterProps): JSX.Element {
  const { t } = currentText();
  const sonnerProps = omit(props, "hidden");
  let layer: HTMLDivElement | undefined;
  onSettled(() => {
    if (!layer) return;
    const markCloseButtons = () => {
      for (const button of layer?.querySelectorAll("[data-close-button]:not([data-cuelume-close])") ?? []) {
        button.setAttribute("data-cuelume-close", "");
        button.setAttribute("data-cuelume-emphasis", "subtle");
      }
    };
    const observer = new MutationObserver(markCloseButtons);
    observer.observe(layer, { childList: true, subtree: true });
    markCloseButtons();
    return () => {
      observer.disconnect();
    };
  });
  return (
    <div ref={layer} data-kb-top-layer="" class={cx("ui-toast-layer", props.hidden && "ui-toast-layer-hidden")}>
      <Sonner
        {...sonnerProps}
        class={cx("ui-toaster", (props.closeButton ?? true) && "ui-toaster-closeable", props.class)}
        theme={props.theme ?? documentColorScheme()}
        position={props.position ?? "top-right"}
        visibleToasts={props.visibleToasts ?? 6}
        duration={props.duration ?? TOAST_DURATION}
        gap={props.gap ?? 8}
        richColors={props.richColors ?? false}
        closeButton={props.closeButton ?? true}
        pauseWhenPageIsHidden={props.pauseWhenPageIsHidden ?? true}
        containerAriaLabel={props.containerAriaLabel ?? t("notification.toast.region")}
        toastOptions={{ closeButtonAriaLabel: t("notification.toast.close"), ...props.toastOptions }}
        icons={{
          success: <CircleCheck class="ui-toast-icon" aria-hidden="true" />,
          info: <Info class="ui-toast-icon" aria-hidden="true" />,
          warning: <TriangleAlert class="ui-toast-icon" aria-hidden="true" />,
          error: <OctagonX class="ui-toast-icon" aria-hidden="true" />,
          loading: <LoaderCircle class="ui-toast-icon ui-toast-loading-icon" aria-hidden="true" />,
          ...props.icons,
        }}
      />
    </div>
  );
}

export type { ToastT } from "solid-sonner";
