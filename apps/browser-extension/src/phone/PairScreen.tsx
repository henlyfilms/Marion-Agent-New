import { AppLogo } from "@openbot/brand";
import { Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, onCleanup, Show } from "solid-js";
import { PersonalApiError, phoneDeviceName, readPairing, saveToken, startPairing } from "./personal-api";

const POLL_MS = 1_500;

export function PairScreen(props: { serverName: string; onPaired: (token: string) => void }) {
  const { t } = useText();
  const [code, setCode] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let poll: number | undefined;
  onCleanup(() => window.clearTimeout(poll));

  function problemText(error: unknown): string {
    if (error instanceof PersonalApiError) {
      if (error.code === "pairing_busy") return t("extension.phone.pairBusy");
      if (error.status === 0) return t("extension.phone.unreachable");
    }
    return t("extension.connection.requestFailed");
  }

  function watch(pairingId: string) {
    poll = window.setTimeout(async () => {
      try {
        const state = await readPairing(pairingId);
        if (state.state === "approved") {
          saveToken(state.token);
          props.onPaired(state.token);
          return;
        }
        if (state.state === "pending") {
          watch(pairingId);
          return;
        }
        setCode(null);
        setBusy(false);
        setProblem(t(state.state === "denied" ? "extension.phone.pairDenied" : "extension.phone.pairExpired"));
      } catch (error) {
        setCode(null);
        setBusy(false);
        setProblem(problemText(error));
      }
    }, POLL_MS);
  }

  async function connect() {
    if (busy()) return;
    setBusy(true);
    setProblem(null);
    try {
      const started = await startPairing(phoneDeviceName());
      setCode(started.code);
      watch(started.pairingId);
    } catch (error) {
      setBusy(false);
      setProblem(problemText(error));
    }
  }

  return (
    <main class="account-login-screen">
      <div class="account-login-shell">
        <header class="account-login-brand-lockup">
          <AppLogo variant="production" animation="blink" interactive class="account-login-logo" />
          <span class="account-login-wordmark">{props.serverName || "Marion"}</span>
        </header>
        <section class="account-login" aria-labelledby="pair-title">
          <h1 id="pair-title" class="account-login-title">
            {t("extension.phone.pairTitle")}
          </h1>
          <p class="account-login-description">{t("extension.phone.pairDescription")}</p>
          <Show
            when={code()}
            fallback={
              <Button type="button" class="account-login-primary" disabled={busy()} onClick={() => void connect()}>
                {t("extension.phone.pairStart")}
              </Button>
            }
          >
            {(shown) => (
              <div class="pp-code" aria-live="polite">
                <p>{t("extension.phone.pairCode")}</p>
                <strong>{shown()}</strong>
                <p>{t("extension.phone.pairWaiting")}</p>
              </div>
            )}
          </Show>
          <Show when={problem()}>{(text) => <p class="pp-problem">{text()}</p>}</Show>
        </section>
      </div>
    </main>
  );
}
