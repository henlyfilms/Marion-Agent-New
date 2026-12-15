import {
  type AgentReasoningEffort,
  type ConversationMemoryChange,
  type ConversationWorkRunContext,
  type ConversationWorkRunUsage,
  countConversationMemoryChanges,
} from "@marion/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button, IconButton } from "../../button";
import { REASONING_LABEL } from "../../components/ProviderModelPicker";
import type { AgentProfile } from "../../data";
import { Brain, ChevronRight, Puzzle, Sparkles, SquareTerminal, Workflow } from "../../icons";
import { type TextValue, useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { WorkRunMeters, type WorkRunPlanUsage } from "../usage/WorkRunMeters";
import { ActivityShine } from "./ActivityShine";
import { StepsRingPill } from "./StepsRingPill";
import { useDuration } from "./Subagents";
import { shortModelLabel } from "./short-model-label";
import { type TraceKeyboard, type TraceSpan, TraceWaterfallDialog } from "./TraceWaterfall";
import {
  useWorkCardLabel,
  WorkCardCollapse,
  WorkCardHeader,
  workCardProviderLogo,
  workCardProviderName,
  workCardSubtitle,
} from "./WorkCard";

export type AgentStep =
  | { id: string; kind: "thinking"; text: string }
  | { id: string; kind: "progress"; text: string; error?: string | undefined }
  | { id: string; kind: "memory"; change: ConversationMemoryChange }
  | { id: string; kind: "memory-summary"; text: string };

const STEPS_MAX_HEIGHT = 220;

const MEMORY_ACTION_LABEL = {
  saved: "chat.steps.saved",
  updated: "chat.steps.updated",
  forgotten: "chat.steps.forgotten",
  notChanged: "chat.steps.notChanged",
} as const;

const STEPS_STICK_THRESHOLD = 24;

export function AgentStepList(props: {
  steps: readonly AgentStep[];
  live: boolean;
  id?: string;
  focus?: { id: string } | null | undefined;
}) {
  const { t } = useText();
  const [capped, setCapped] = createSignal(false);
  let viewport: HTMLElement | undefined;
  let content: HTMLOListElement | undefined;
  let pinned = true;
  let following = false;
  const distanceFromEnd = (element: HTMLElement) => element.scrollHeight - element.scrollTop - element.clientHeight;
  const followNewest = (smooth: boolean) => {
    const element = viewport;
    if (!element) return;
    const animate = smooth && !prefersReducedMotion();
    following = animate;
    element.scrollTo({ top: element.scrollHeight, behavior: animate ? "smooth" : "auto" });
  };
  const releaseFollow = () => {
    following = false;
  };
  const trackScroll = () => {
    const element = viewport;
    if (!element || following) return;
    pinned = distanceFromEnd(element) <= STEPS_STICK_THRESHOLD;
  };
  const finishFollow = () => {
    following = false;
    trackScroll();
  };
  onSettled(() => {
    const element = content;
    if (!element) return;
    let measured = false;
    const observer = new ResizeObserver(() => {
      setCapped(element.offsetHeight > STEPS_MAX_HEIGHT);
      if (props.live && pinned) followNewest(measured);
      measured = true;
    });
    observer.observe(element);
    return () => observer.disconnect();
  });
  createEffect(
    () => props.focus,
    (focus) => {
      if (!focus) return;
      pinned = false;
      const step = content?.querySelector(`[data-step-id="${CSS.escape(focus.id)}"]`);
      step?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
    },
  );
  return (
    <section
      ref={viewport}
      id={props.id}
      class="agent-steps-viewport"
      aria-label={t("chat.steps.list")}
      data-capped={capped() ? "" : undefined}
      data-scrolls={capped() ? "" : undefined}
      data-live={props.live ? "" : undefined}
      tabindex={capped() ? 0 : undefined}
      onScroll={trackScroll}
      onScrollEnd={finishFollow}
      onWheel={releaseFollow}
      onTouchStart={releaseFollow}
      onPointerDown={releaseFollow}
      onKeyDown={releaseFollow}
    >
      <ol ref={content} class="agent-steps-list">
        <For each={props.steps} keyed={(step) => step.id}>
          {(step, index) => (
            <li
              class="agent-step"
              data-kind={step().kind}
              data-step-id={step().id}
              data-focused={props.focus?.id === step().id ? "" : undefined}
            >
              <StepIcon kind={step().kind} />
              <StepBody step={step()} newest={props.live && index() === props.steps.length - 1} />
            </li>
          )}
        </For>
      </ol>
    </section>
  );
}

function StepBody(props: { step: AgentStep; newest: boolean }) {
  const text = useText();
  const failure = () => (props.step.kind === "progress" && props.step.error ? props.step : undefined);
  return (
    <Show when={failure()} fallback={stepBody(props.step, props.newest, text)}>
      {(step) => <FailedStep text={text.sourceText(step().text)} error={step().error} newest={props.newest} />}
    </Show>
  );
}

function stepBody(step: AgentStep, newest: boolean, text: TextValue): JSX.Element {
  if (step.kind === "memory") {
    const change = step.change;
    return (
      <span class="agent-step-memory" data-action={change.action}>
        <span class="agent-step-memory-action">{text.t(MEMORY_ACTION_LABEL[change.action])}</span>
        <Show when={change.previousText}>
          {(previous) => (
            <s class="agent-step-memory-previous" dir="auto">
              {previous()}
            </s>
          )}
        </Show>
        {change.action === "forgotten" ? <s dir="auto">{change.text}</s> : <span dir="auto">{change.text}</span>}
      </span>
    );
  }
  if (step.kind === "thinking") {
    return (
      <span class={["agent-step-text", { "agent-activity-label": newest }]} dir="auto">
        {step.text}
        {newest && <ActivityShine text={step.text} />}
      </span>
    );
  }
  const label = text.sourceText(step.text);
  return (
    <span class={["agent-step-text", { "agent-activity-label": newest }]}>
      {label}
      {newest && <ActivityShine text={label} />}
    </span>
  );
}

function FailedStep(props: { text: string; error: string | undefined; newest: boolean }) {
  const { t } = useText();
  const outputId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const expanded = () => (open() ? "true" : "false");
  const controls = () => (open() ? outputId : undefined);
  const label = () => t(open() ? "chat.steps.hideError" : "chat.steps.showError");
  return (
    <div class="agent-step-failed">
      <span class={["agent-step-text", { "agent-activity-label": props.newest }]}>
        {props.text}
        <Show when={props.newest}>
          <ActivityShine text={props.text} />
        </Show>
      </span>
      <Button
        type="button"
        variant="ghost"
        class="agent-step-error-toggle"
        aria-expanded={expanded()}
        aria-controls={controls()}
        onClick={() => setOpen(!open())}
      >
        <ChevronRight class="agent-steps-chevron" aria-hidden="true" />
        {label()}
      </Button>
      <Show when={open()}>
        <pre id={outputId} class="agent-step-error" dir="auto">
          {props.error}
        </pre>
      </Show>
    </div>
  );
}

function StepIcon(props: { kind: AgentStep["kind"] }) {
  return (
    <>
      {props.kind === "thinking" ? (
        <Sparkles class="agent-step-icon" aria-hidden="true" />
      ) : props.kind === "progress" ? (
        <Puzzle class="agent-step-icon" aria-hidden="true" />
      ) : (
        <Brain class="agent-step-icon" aria-hidden="true" />
      )}
    </>
  );
}

function stepsSummary(steps: readonly AgentStep[], text: TextValue): string {
  const work = steps.filter((step) => step.kind === "thinking" || step.kind === "progress").length;
  const changes = steps.flatMap((step) => (step.kind === "memory" ? [step.change] : []));
  const counts = countConversationMemoryChanges(changes);
  const memory = text.format.list(
    [
      counts.saved ? text.t("chat.steps.memorySaved", { count: counts.saved }) : null,
      counts.updated ? text.t("chat.steps.memoryUpdated", { count: counts.updated }) : null,
      counts.forgotten ? text.t("chat.steps.memoryForgotten", { count: counts.forgotten }) : null,
      counts.notChanged ? text.t("chat.steps.memoryNotChanged", { count: counts.notChanged }) : null,
    ].filter((part): part is string => part !== null),
  );
  const fallback = steps.find((step) => step.kind === "memory-summary");
  return [
    work > 0 ? text.t("chat.steps.count", { count: work }) : null,
    changes.length > 0 ? text.t("chat.steps.memory", { changes: memory }) : null,
    fallback?.kind === "memory-summary" ? text.sourceText(fallback.text) : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

export interface AgentStepsTrace {
  spans: () => readonly TraceSpan[];
  keyboard: TraceKeyboard;
  canSelectSpan?: (id: string) => boolean;
  onSelectSpan?: (id: string) => void;
}

function WorkTraceIcon(props: { onOpen: () => void }) {
  const { t } = useText();
  return (
    <IconButton
      type="button"
      variant="ghost"
      size="icon-xs"
      class="work-trace-button"
      label={t("chat.trace.title")}
      aria-haspopup="dialog"
      onClick={props.onOpen}
    >
      <Workflow aria-hidden="true" />
    </IconButton>
  );
}

export interface WorkTraceOpener {
  openedAt: () => number | null;
  open: () => void;
  close: () => void;
}

export function createWorkTraceOpener(): WorkTraceOpener {
  const [openedAt, setOpenedAt] = createSignal<number | null>(null);
  return { openedAt, open: () => setOpenedAt(Date.now()), close: () => setOpenedAt(null) };
}

export function WorkTraceButton(props: { trace: AgentStepsTrace; opener?: WorkTraceOpener | undefined }) {
  const opener = props.opener ?? createWorkTraceOpener();
  return (
    <>
      <WorkTraceIcon onOpen={opener.open} />
      <Show when={opener.openedAt()}>
        {(at) => (
          <TraceWaterfallDialog
            open
            onOpenChange={(open) => {
              if (!open) opener.close();
            }}
            spans={props.trace.spans()}
            now={at()}
            keyboard={props.trace.keyboard}
          />
        )}
      </Show>
    </>
  );
}

interface AgentStepsRuntime {
  provider: string;
  model: string;
  effort?: AgentReasoningEffort | undefined;
}

export interface AgentStepsFacts {
  durationMs: number;
  failed: number;
  stopped?: true | undefined;
  runtime?: AgentStepsRuntime | undefined;
}

export function AgentStepsDisclosure(props: {
  steps: readonly AgentStep[];
  defaultOpen: boolean;
  trace?: AgentStepsTrace | undefined;
  facts?: AgentStepsFacts | undefined;
  list?: boolean | undefined;
  context?: ConversationWorkRunContext | null | undefined;
  usage?: ConversationWorkRunUsage | null | undefined;
  plan?: WorkRunPlanUsage | null | undefined;
  owner?: AgentProfile | undefined;
  planSteps?: { done: number; total: number } | null | undefined;
  onOpenInMarionCode?: (() => void) | undefined;
}) {
  const text = useText();
  const cardLabel = useWorkCardLabel();
  const duration = useDuration();
  const turnTime = (ms: number) => duration(Math.round(ms / 1_000) * 1_000);
  const panelId = createUniqueId();
  const [choice, setChoice] = createSignal<boolean>();
  const [traceOpenedAt, setTraceOpenedAt] = createSignal<number | null>(null);
  const [traceUsed, setTraceUsed] = createSignal(false);
  const open = () => props.list !== false && (choice() ?? props.defaultOpen);
  const [focus, setFocus] = createSignal<{ id: string } | null>(null);
  const isStep = (id: string) => props.steps.some((step) => step.id === id);
  const canSelectSpan = (id: string) =>
    (props.list !== false && isStep(id)) || (props.trace?.canSelectSpan?.(id) ?? false);
  const selectSpan = (id: string) => {
    setTraceOpenedAt(null);
    if (!isStep(id)) {
      props.trace?.onSelectSpan?.(id);
      return;
    }
    setChoice(true);
    setFocus({ id });
  };
  const opensTrace = () => props.trace !== undefined && props.list === false;
  const openTrace = () => {
    setTraceUsed(true);
    setTraceOpenedAt(Date.now());
  };
  const activate = () => {
    if (opensTrace()) {
      openTrace();
      return;
    }
    setFocus(null);
    setChoice(!open());
  };
  const runtime = () => props.facts?.runtime;
  const summary = () => stepsSummary(props.steps, text);
  const role = () => (props.owner ? { kind: "agent" as const, agent: props.owner } : undefined);
  const subtitleText = () => {
    const current = runtime();
    if (!current) return "";
    return workCardSubtitle([
      workCardProviderName(current.provider),
      shortModelLabel(current.provider, current.model),
      current.effort ? text.t(REASONING_LABEL[current.effort]) : null,
    ]);
  };
  const status = () => {
    const facts = props.facts;
    if (facts?.stopped) return text.t("chat.steps.stoppedAfter", { time: turnTime(facts.durationMs) });
    return facts
      ? text.t("chat.workRun.status.completed", { time: turnTime(facts.durationMs) })
      : text.t("chat.workRun.status.done");
  };
  const traceDialog = () => (
    <Show when={traceUsed() && props.trace}>
      {(trace) => {
        const spans = createMemo(() => trace().spans());
        return (
          <TraceWaterfallDialog
            open={traceOpenedAt() !== null}
            onOpenChange={(next) => {
              if (!next) setTraceOpenedAt(null);
            }}
            spans={spans()}
            now={traceOpenedAt() ?? 0}
            keyboard={trace().keyboard}
            canSelectSpan={canSelectSpan}
            onSelectSpan={selectSpan}
          />
        );
      }}
    </Show>
  );
  const compact = () => (
    <div class="agent-steps agent-steps-compact">
      <Button
        type="button"
        variant="ghost"
        class="agent-steps-header"
        aria-haspopup={opensTrace() ? "dialog" : undefined}
        aria-label={opensTrace() ? text.t("chat.trace.title") : undefined}
        disabled={!opensTrace()}
        onClick={activate}
      >
        <span class="agent-steps-summary">{summary()}</span>
        <Show when={props.planSteps}>{(steps) => <StepsRingPill done={steps().done} total={steps().total} />}</Show>
        <Show when={props.facts}>
          {(facts) => (
            <span class="agent-steps-duration">
              {facts().stopped
                ? text.t("chat.steps.stoppedAfter", { time: turnTime(facts().durationMs) })
                : turnTime(facts().durationMs)}
            </span>
          )}
        </Show>
        <Show when={opensTrace()}>
          <Workflow class="agent-steps-chevron" aria-hidden="true" />
        </Show>
      </Button>
      {traceDialog()}
    </div>
  );
  return (
    <Show when={props.steps.length > 0}>
      <Show when={props.list !== false} fallback={compact()}>
        <section
          class="work-run-card agent-steps"
          data-status="completed"
          data-open={open() ? "" : undefined}
          aria-label={cardLabel(role(), summary())}
        >
          <WorkCardHeader
            role={role()}
            provider={workCardProviderLogo(runtime()?.provider)}
            title={<span class="agent-steps-summary">{summary()}</span>}
            titleText={summary()}
            subtitle={subtitleText()}
            subtitleText={subtitleText()}
            extra={
              <>
                <Show when={props.planSteps}>
                  {(steps) => <StepsRingPill done={steps().done} total={steps().total} />}
                </Show>
                <Show when={(props.facts?.failed ?? 0) > 0}>
                  <Badge class="agent-steps-failed">
                    {text.t("chat.steps.failed", { count: props.facts?.failed ?? 0 })}
                  </Badge>
                </Show>
              </>
            }
            meters={
              <WorkRunMeters
                usage={props.usage ?? null}
                context={props.context}
                live={false}
                plan={props.plan}
                showFiveHourPercent
                size="sm"
              />
            }
            trace={
              <Show when={props.trace}>
                <WorkTraceIcon onOpen={openTrace} />
              </Show>
            }
            state="completed"
            status={status()}
            action={
              <Show when={props.onOpenInMarionCode}>
                {(openInMarionCode) => (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    class="work-run-marion-code"
                    aria-label={text.t("chat.workCard.openInMarionCodeLabel")}
                    title={text.t("chat.workCard.openInMarionCodeLabel")}
                    onClick={() => openInMarionCode()()}
                  >
                    <SquareTerminal aria-hidden="true" />
                    {text.t("chat.workCard.openInMarionCode")}
                  </Button>
                )}
              </Show>
            }
            toggle={{ expanded: open(), controls: panelId, onActivate: activate }}
            onMark={props.trace ? openTrace : undefined}
          />
          {traceDialog()}
          <WorkCardCollapse open={open()} id={panelId}>
            <AgentStepList steps={props.steps} live={false} focus={focus()} />
          </WorkCardCollapse>
        </section>
      </Show>
    </Show>
  );
}
