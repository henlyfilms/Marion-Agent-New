import { ArrowLeft } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";

declare global {
  interface Navigator {
    standalone?: boolean;
  }
}

function phoneInstalled(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

export function PhoneSettingsScreen(props: {
  serverName: string;
  deviceName: string | null;
  onBack: () => void;
  onForget: () => void;
}) {
  const { t } = useText();
  return (
    <div class="ch-chat">
      <header class="ch-topbar">
        <button type="button" class="ch-back" aria-label={t("common.back")} onClick={() => props.onBack()}>
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <span class="ch-title">
          <span class="ch-title-name">{t("extension.phone.settingsTitle")}</span>
        </span>
      </header>
      <div class="ps-body">
        <dl class="ps-rows">
          <div>
            <dt>{t("extension.phone.server")}</dt>
            <dd dir="auto">{props.serverName}</dd>
          </div>
          <Show when={props.deviceName}>
            {(name) => (
              <div>
                <dt>{t("extension.phone.device")}</dt>
                <dd dir="auto">{name()}</dd>
              </div>
            )}
          </Show>
        </dl>
        <Show when={!phoneInstalled()}>
          <section class="ps-install">
            <h2>{t("extension.phone.installTitle")}</h2>
            <p>{t("extension.phone.installHint")}</p>
          </section>
        </Show>
        <button type="button" class="ps-forget" onClick={() => props.onForget()}>
          {t("extension.phone.forget")}
        </button>
      </div>
    </div>
  );
}
