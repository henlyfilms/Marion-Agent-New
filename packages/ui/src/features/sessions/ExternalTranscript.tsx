import type { ExternalNotice, ExternalSessionMessage, ExternalSessionStep } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, ChevronRight, MessageCircleQuestionMark } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { DotMatrixSpinner, LivePlanCard } from "../conversation/LivePlanCard";
import { MarkdownMessageText } from "../conversation/MarkdownMessageText";
import { createClock, useDuration } from "../conversation/Subagents";
import { TaskMark } from "../conversation/TaskList";
import { changedLines, STEP_COUNT_KEYS, STEP_NAME_KEYS, stepCounts, stepSubject } from "./external-session-view";

type MessageOf<Type extends ExternalSessionMessage["type"]> = Extract<ExternalSessionMessage, { type: Type }>;

export interface ExternalTranscriptProps {
  messages: readonly ExternalSessionMessage[];
  newFrom: string | null;
  working: boolean;
  workingSince: number | null;
  onOpenLink: (url: string) => void;
}

const NOTICE_TEXT = {
  compacted: "app.externalSessions.notice.compacted",
  interrupted: "app.externalSessions.notice.interrupted",
  error: "app.externalSessions.notice.error",
} as const satisfies Record<ExternalNotice, AppTextKey>;

export function ExternalTranscript(props: ExternalTranscriptProps) {
  const { t } = useText();
  return (
    <>
      <For each={props.messages} keyed={(message) => message.id}>
        {(message) => (
          <>
            <Show when={props.newFrom === message().id}>
              <p class="external-new" role="note">
                {t("app.externalSessions.new")}
              </p>
            </Show>
            <TranscriptMessage message={message()} onOpenLink={props.onOpenLink} />
          </>
        )}
      </For>
      <Show when={props.working}>
        <Working since={props.workingSince} messages={props.messages} />
      </Show>
    </>
  );
}

function TranscriptMessage(props: { message: ExternalSessionMessage; onOpenLink: (url: string) => void }) {
  const { t } = useText();
  const of = <Type extends ExternalSessionMessage["type"]>(type: Type) => {
    const isType = (message: ExternalSessionMessage): message is MessageOf<Type> => message.type === type;
    return isType(props.message) ? props.message : undefined;
  };
  return (
    <Switch>
      <Match when={of("user")}>
        {(message) => (
          <div class="external-message external-message-user">
            <div class="external-message-bubble">
              <Show when={message().text}>
                <TranscriptText body={message().text} onOpenLink={props.onOpenLink} />
              </Show>
              <Show when={message().images > 0}>
                <span class="external-message-images">
                  {t("app.externalSessions.images", { count: message().images })}
                </span>
              </Show>
            </div>
          </div>
        )}
      </Match>
      <Match when={of("assistant")}>
        {(message) => (
          <div class="external-message">
            <TranscriptText body={message().text} onOpenLink={props.onOpenLink} />
          </div>
        )}
      </Match>
      <Match when={of("steps")}>{(message) => <Steps steps={message().steps} onOpenLink={props.onOpenLink} />}</Match>
      <Match when={of("plan")}>
        {(message) => (
          <LivePlanCard
            class="external-plan"
            summary={message().intro ?? t("app.externalSessions.plan")}
            items={message().items.map((item, index) => ({ id: String(index), label: item.text, state: item.state }))}
            activity={null}
          />
        )}
      </Match>
      <Match when={of("report")}>
        {(message) => (
          <Fold
            label={
              message().text && message().title
                ? t("app.externalSessions.report", { name: message().title ?? "" })
                : (message().title ?? t("app.externalSessions.reportUnnamed"))
            }
            disabled={!message().text}
          >
            <div class="external-fold-card">
              <TranscriptText body={message().text} onOpenLink={props.onOpenLink} />
            </div>
          </Fold>
        )}
      </Match>
      <Match when={of("question")}>{(message) => <Questions questions={message().questions} />}</Match>
      <Match when={of("recap")}>
        {(message) => (
          <section class="external-recap" aria-label={t("app.externalSessions.recap")}>
            <p dir="auto">{message().text}</p>
            <Show when={message().ask}>{(ask) => <p class="external-recap-ask">{ask()}</p>}</Show>
          </section>
        )}
      </Match>
      <Match when={of("notice")}>
        {(message) => (
          <p class="external-notice" data-notice={message().notice}>
            <span>{message().text ?? t(NOTICE_TEXT[message().notice])}</span>
          </p>
        )}
      </Match>
    </Switch>
  );
}

function TranscriptText(props: { body: string; onOpenLink: (url: string) => void }) {
  return (
    <div class="message-copy message-markdown external-text">
      <MarkdownMessageText
        body={props.body}
        agents={[]}
        onSelectAgent={() => undefined}
        imagesAsLinks
        onOpenLink={props.onOpenLink}
      />
    </div>
  );
}

function Fold(props: {
  label: string;
  meta?: JSX.Element;
  disabled?: boolean | undefined;
  failed?: boolean | undefined;
  children: JSX.Element;
}) {
  const panelId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const mounted = createMemo<boolean>((previous) => previous === true || open());
  return (
    <div class="external-fold" data-open={open() ? "" : undefined} data-failed={props.failed ? "" : undefined}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        class="external-fold-toggle"
        disabled={props.disabled}
        aria-expanded={open() ? "true" : "false"}
        aria-controls={panelId}
        onClick={() => setOpen(!open())}
      >
        <span class="external-fold-label" dir="auto">
          {props.label}
        </span>
        {props.meta}
        <Show when={!props.disabled}>
          <ChevronRight class="external-fold-chevron" aria-hidden="true" />
        </Show>
      </Button>
      <div class="external-fold-panel" id={panelId} inert={open() ? undefined : true}>
        <div class="external-fold-content">
          <Show when={mounted()}>{props.children}</Show>
        </div>
      </div>
    </div>
  );
}

function useStepText() {
  const { t } = useText();
  return (step: ExternalSessionStep) => {
    const subject = stepSubject(step);
    if (step.kind === "thought") return t("app.externalSessions.step.thought");
    if (step.kind === "image" && !subject) return t("app.externalSessions.step.imageUnnamed");
    const key = STEP_NAME_KEYS[step.kind];
    return key ? t(key, { name: subject }) : subject || t("app.externalSessions.step.unnamed");
  };
}

function ChangeCount(props: { steps: readonly ExternalSessionStep[] }) {
  const { t, format } = useText();
  const changed = createMemo(() => changedLines(props.steps));
  return (
    <Show when={changed()}>
      {(lines) => (
        <span
          class="external-changes"
          role="img"
          aria-label={t("app.externalSessions.changed", { added: lines().added, removed: lines().removed })}
        >
          <span data-change="added">+{format.number(lines().added)}</span>
          <span data-change="removed">−{format.number(lines().removed)}</span>
        </span>
      )}
    </Show>
  );
}

function Steps(props: { steps: readonly ExternalSessionStep[]; onOpenLink: (url: string) => void }) {
  const { t } = useText();
  const stepText = useStepText();
  const single = () => (props.steps.length === 1 ? props.steps[0] : undefined);
  const summary = () => {
    const text = stepCounts(props.steps)
      .map(({ kind, count }) => t(STEP_COUNT_KEYS[kind], { count }))
      .join(", ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  const failed = () => props.steps.filter((step) => step.state === "failed").length;
  return (
    <Show
      when={single()}
      fallback={
        <Fold
          label={summary()}
          meta={
            <>
              <ChangeCount steps={props.steps} />
              <Show when={failed() > 0}>
                <span class="external-failed">{t("app.externalSessions.failed", { count: failed() })}</span>
              </Show>
            </>
          }
        >
          <ul class="external-steps">
            <For each={props.steps} keyed={(step) => step.id}>
              {(step) => (
                <li>
                  <Step step={step()} label={stepText(step())} onOpenLink={props.onOpenLink} />
                </li>
              )}
            </For>
          </ul>
        </Fold>
      }
    >
      {(step) => <Step step={step()} label={stepText(step())} onOpenLink={props.onOpenLink} />}
    </Show>
  );
}

function Step(props: { step: ExternalSessionStep; label: string; onOpenLink: (url: string) => void }) {
  const { t } = useText();
  const detail = () => (props.step.detail && props.step.detail !== props.label ? props.step.detail : null);
  const lines = () => (props.step.added !== null && props.step.output ? props.step.output.split("\n") : null);
  return (
    <Fold
      label={props.label}
      failed={props.step.state === "failed"}
      disabled={!detail() && !props.step.output}
      meta={
        <>
          <ChangeCount steps={[props.step]} />
          <Show when={props.step.state === "failed"}>
            <span class="external-failed">{t("app.externalSessions.stepFailed")}</span>
          </Show>
        </>
      }
    >
      <Show
        when={props.step.kind !== "thought"}
        fallback={
          <div class="external-fold-card external-thought">
            <TranscriptText body={props.step.output ?? ""} onOpenLink={props.onOpenLink} />
          </div>
        }
      >
        <div class="external-fold-card external-step-body">
          <Show when={detail()}>{(text) => <pre dir="ltr">{text()}</pre>}</Show>
          <Show when={props.step.output}>
            {(output) => (
              <pre class="external-step-output" dir="ltr">
                <Show when={lines()} fallback={output()}>
                  {(all) => (
                    <For each={all()}>
                      {(line) => (
                        <span data-line={line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined}>
                          {`${line}\n`}
                        </span>
                      )}
                    </For>
                  )}
                </Show>
              </pre>
            )}
          </Show>
        </div>
      </Show>
    </Fold>
  );
}

function Questions(props: { questions: MessageOf<"question">["questions"] }) {
  const { t } = useText();
  return (
    <section class="external-questions" aria-label={t("app.externalSessions.question")}>
      <For each={props.questions}>
        {(entry) => {
          const chosen = (option: string) => entry.answer?.split(", ").includes(option) || entry.answer === option;
          return (
            <div class="external-question">
              <p class="external-question-text" dir="auto">
                <MessageCircleQuestionMark aria-hidden="true" />
                {entry.question}
              </p>
              <ul>
                <For each={entry.options}>
                  {(option) => (
                    <li class="external-question-option" data-chosen={chosen(option) ? "" : undefined}>
                      <span class="external-question-mark">
                        <TaskMark state={chosen(option) ? "done" : "pending"} />
                      </span>
                      <span dir="auto">{option}</span>
                    </li>
                  )}
                </For>
              </ul>
              <Show when={entry.answer && !entry.options.some(chosen)}>
                <p class="external-question-answer" dir="auto">
                  {entry.answer}
                </p>
              </Show>
            </div>
          );
        }}
      </For>
    </section>
  );
}

function Working(props: { since: number | null; messages: readonly ExternalSessionMessage[] }) {
  const { t } = useText();
  const duration = useDuration();
  const stepText = useStepText();
  const now = createClock(() => true);
  const running = () => {
    const last = props.messages.findLast((message) => message.type !== "plan" && message.type !== "recap");
    const step = last?.type === "steps" ? last.steps.at(-1) : undefined;
    return step?.state === "running" ? stepText(step) : null;
  };
  return (
    <p class="external-working" role="status">
      <span class="external-working-mark">
        <DotMatrixSpinner />
      </span>
      <span class="external-working-text" dir="auto">
        {running() ?? t("app.externalSessions.thinking")}
      </span>
      <Show when={props.since}>
        {(since) => (
          <span class="external-working-time" aria-hidden="true">
            {duration(Math.max(0, now() - since()))}
          </span>
        )}
      </Show>
    </p>
  );
}
