import type { ComputersOverview, MacStep } from "@marion/contracts/ipc";
import { Button, Laptop } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { honestText } from "./honest-text";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import "./mac-step-cards.css";

const ARM_AFTER_MS = 1_000;

function HonestText(props: { text: string }) {
  const parts = createMemo(() => honestText(props.text));
  return (
    <For each={parts()}>
      {(part) => (part.marker ? <span class="mac-step-marker">{part.text}</span> : <span>{part.text}</span>)}
    </For>
  );
}

function MacStepCard(props: { step: MacStep }) {
  const { t, errorMessage } = useText();
  const { applyOverview } = useServers();
  const [busy, setBusy] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const onPhone = document.documentElement.dataset.marionPhone !== undefined;
  onSettled(() => {
    const timer = window.setTimeout(() => setArmed(true), ARM_AFTER_MS);
    return () => window.clearTimeout(timer);
  });

  const run = async (action: () => Promise<ComputersOverview>) => {
    setBusy(true);
    setError(null);
    try {
      applyOverview(await action());
    } catch (cause) {
      setError(errorMessage(cause, t("server.macSteps.card.failed")));
    } finally {
      setBusy(false);
    }
  };
  const answer = (allow: boolean) => {
    const { computerId, id, command, folder } = props.step;
    void run(() => serversPort().computers.answerMacStep({ computerId, id, command, folder, allow }));
  };
  const stop = () => {
    const { computerId, id } = props.step;
    void run(() => serversPort().computers.stopMacStep({ computerId, id }));
  };
  const running = () => props.step.state === "running";

  return (
    <article class="mac-step-card">
      <p class="mac-step-title" role="status">
        <Laptop aria-hidden="true" />
        <span>
          {t(running() ? "server.macSteps.card.running" : "server.macSteps.card.open", {
            bot: honestText(props.step.agentName)
              .map((part) => part.text)
              .join(""),
            computer: props.step.computerName,
          })}
        </span>
      </p>
      <code class="mac-step-command mac-step-text mac-step-exact" dir="ltr">
        <HonestText text={props.step.command} />
      </code>
      <dl class="mac-step-details">
        <dt>{t("server.macSteps.card.folder")}</dt>
        <dd>
          <Show when={props.step.folder} fallback={t("server.macSteps.card.homeFolder")}>
            {(folder) => (
              <code class="mac-step-text mac-step-exact" dir="ltr">
                <HonestText text={folder()} />
              </code>
            )}
          </Show>
        </dd>
        <dt>{t("server.macSteps.card.reason")}</dt>
        <dd class="mac-step-text">
          <HonestText text={props.step.reason} />
        </dd>
      </dl>
      <Show when={error()}>
        {(message) => (
          <p class="mac-step-error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <div class="mac-step-footer">
        <p>
          {onPhone
            ? t("server.macSteps.card.onMac")
            : t(props.step.state === "changed" ? "server.macSteps.card.changed" : "server.macSteps.card.warning", {
                computer: props.step.computerName,
              })}
        </p>
        <Show when={!onPhone}>
          <Show
            when={running()}
            fallback={
              <>
                <Button variant="ghost" size="sm" disabled={busy()} onClick={() => answer(false)}>
                  {t("server.macSteps.card.decline")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy() || !armed() || props.step.state === "changed"}
                  onClick={() => answer(true)}
                >
                  {t("server.macSteps.card.allow")}
                </Button>
              </>
            }
          >
            <Button variant="outline" size="sm" disabled={busy()} onClick={stop}>
              {t("server.macSteps.card.stop")}
            </Button>
          </Show>
        </Show>
      </div>
    </article>
  );
}

export function MacStepCards() {
  const { t } = useText();
  const { computers } = useServers();
  return (
    <Show when={computers().macSteps.length > 0}>
      <section class="mac-step-cards" aria-label={t("server.macSteps.title")}>
        <For
          each={computers().macSteps}
          keyed={({ computerId, id, command, folder }) => JSON.stringify([computerId, id, command, folder])}
        >
          {(step) => <MacStepCard step={step()} />}
        </For>
      </section>
    </Show>
  );
}
