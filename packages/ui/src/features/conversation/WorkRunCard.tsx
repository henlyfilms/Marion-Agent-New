import type { ProviderLogoVariant } from "@marion/brand";
import type {
  ConversationPlan,
  ConversationWorkRun,
  ConversationWorkRunProvider,
  ConversationWorkRunStatus,
  ConversationWorkRunStep,
  ConversationWorkRunStepKind,
} from "@marion/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@marion/i18n";
import {
  Badge,
  Button,
  ChevronDown,
  CircleCheck,
  Cloud,
  ExternalLink,
  FolderOpen,
  Hand,
  Monitor,
  Square,
  SquareTerminal,
  TriangleAlert,
} from "@marion/ui";
import { createEffect, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { REASONING_LABEL } from "../../components/ProviderModelPicker";
import { useText } from "../../text";
import { WorkRunMeters, type WorkRunPlanUsage } from "../usage/WorkRunMeters";
import { type AgentStepsTrace, createWorkTraceOpener, WorkTraceButton } from "./AgentSteps";
import { LivePlanCard } from "./LivePlanCard";
import { StepsRingPill } from "./StepsRingPill";
import { createClock, timeOf, useDuration } from "./Subagents";
import { shortModelLabel } from "./short-model-label";
import type { TaskListItem } from "./TaskList";
import { useWorkCardLabel, WorkCardCollapse, WorkCardHeader, type WorkCardState } from "./WorkCard";
import { WorkRunActivityFeed } from "./WorkRunActivity";

const BUILDER_ROLE = { kind: "builder" } as const;
const STOP_RETRY_MS = 5000;

export type WorkRunSessionUsage = WorkRunPlanUsage;

export interface WorkRunCardProps {
  run: ConversationWorkRun;
  trace?: AgentStepsTrace | undefined;
  session?: WorkRunSessionUsage | null | undefined;
  showFiveHourPercent?: boolean | undefined;
  onOpenLink?: ((url: string) => void) | undefined;
  onStop?: (() => void) | undefined;
  onOpenInMarionCode?: ((folder: string | null, threadId?: string | undefined) => void) | undefined;
}

type WorkRunProviderName = ConversationWorkRunProvider | "cloud";

const PROVIDER_LABEL = {
  claude: "chat.workRun.provider.claude",
  codex: "chat.workRun.provider.codex",
  gemini: "chat.workRun.provider.gemini",
  antigravity: "chat.workRun.provider.antigravity",
  opencode: "chat.workRun.provider.opencode",
  ollama: "chat.workRun.provider.ollama",
  cloud: "chat.workRun.provider.cloud",
} as const satisfies Record<WorkRunProviderName, AppTextKey>;

const PROVIDER_LOGO = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
  antigravity: "antigravity",
  opencode: "opencode",
  ollama: "ollama",
} as const satisfies Record<ConversationWorkRunProvider, ProviderLogoVariant>;

const STATE = {
  running: "running",
  completed: "completed",
  failed: "failed",
  stopped: "stopped",
} as const satisfies Record<ConversationWorkRunStatus, WorkCardState>;

interface WorkRunTimes {
  started: string;
  ended: string | null;
}

function workRunTimes(
  run: ConversationWorkRun,
  date: (value: number, options: Intl.DateTimeFormatOptions) => string,
  options: Intl.DateTimeFormatOptions,
): WorkRunTimes {
  const ended = run.endedAt ? Date.parse(run.endedAt) : Number.NaN;
  return {
    started: date(Date.parse(run.startedAt), options),
    ended: Number.isFinite(ended) ? date(ended, options) : null,
  };
}

const CLOCK_TIME = { timeStyle: "short" } as const satisfies Intl.DateTimeFormatOptions;
const FULL_TIME = { dateStyle: "medium", timeStyle: "short" } as const satisfies Intl.DateTimeFormatOptions;

function timesTitle(t: AppTranslate, run: ConversationWorkRun, times: WorkRunTimes): string {
  if (times.ended === null) return t("chat.workRun.times.running", { started: times.started });
  return run.status === "stopped"
    ? t("chat.workRun.times.stopped", { started: times.started, ended: times.ended })
    : t("chat.workRun.times.ended", { started: times.started, ended: times.ended });
}

function statusText(t: AppTranslate, run: ConversationWorkRun, time: string, clock: WorkRunTimes): string {
  switch (run.status) {
    case "running":
      return t("chat.workRun.status.running", { time });
    case "completed":
      return run.kind === "cloud"
        ? t("chat.workRun.status.started", { time })
        : t("chat.workRun.status.completed", { time });
    case "failed":
      return t("chat.workRun.status.failed", { time });
    case "stopped":
      return t("chat.workRun.status.stopped", { stopped: clock.ended ?? time, started: clock.started });
  }
}

function stepText(t: AppTranslate, step: ConversationWorkRunStep): string {
  switch (step.kind) {
    case "start":
      return t("chat.workRun.step.start", { detail: step.detail });
    case "launch-repo":
      return t("chat.workRun.step.launchRepo", { detail: step.detail });
    case "launch-folder":
      return t("chat.workRun.step.launchFolder", { detail: step.detail });
    case "link":
      return t("chat.workRun.step.link");
    case "finish":
      return t("chat.workRun.step.finish");
    case "stop":
      return t("chat.workRun.step.stop");
    case "error":
      return step.detail;
  }
}

function StepIcon(props: { kind: ConversationWorkRunStepKind }) {
  return (
    <Switch fallback={<FolderOpen class="work-run-step-icon" aria-hidden="true" />}>
      <Match when={props.kind === "launch-repo" || props.kind === "launch-folder" || props.kind === "link"}>
        <Cloud class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "finish"}>
        <CircleCheck class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "stop"}>
        <Square class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "error"}>
        <TriangleAlert class="work-run-step-icon" aria-hidden="true" />
      </Match>
    </Switch>
  );
}

const VISIBLE_STEPS_COLLAPSED = 4;

const LEADING_STEP_KINDS: ReadonlySet<ConversationWorkRunStepKind> = new Set(["start", "launch-repo", "launch-folder"]);

function workRunPlanItems(plan: ConversationPlan, live: boolean): TaskListItem[] {
  return plan.steps.map((step) => {
    const state = step.status === "completed" ? "done" : step.status === "inProgress" && live ? "active" : "pending";
    return { id: step.id, label: state === "active" ? (step.activeText ?? step.text) : step.text, state };
  });
}

export function WorkRunCard(props: WorkRunCardProps) {
  const { t, format } = useText();
  const cardLabel = useWorkCardLabel();
  const traceOpener = createWorkTraceOpener();
  const duration = useDuration();
  const now = createClock(() => props.run.status === "running");
  const [stepsExpanded, setStepsExpanded] = createSignal(false);
  const [planOpen, setPlanOpen] = createSignal(false);
  const planId = createUniqueId();
  const planSteps = () => {
    const plan = props.run.plan;
    if (!plan || plan.steps.length === 0) return null;
    return { done: plan.steps.filter((step) => step.status === "completed").length, total: plan.steps.length };
  };
  const [stopping, setStopping] = createSignal(false);
  createEffect(stopping, (pressed) => {
    if (!pressed) return;
    const retry = setTimeout(() => setStopping(false), STOP_RETRY_MS);
    return () => clearTimeout(retry);
  });
  const elapsed = () => duration(timeOf(props.run.endedAt, now()) - timeOf(props.run.startedAt, now()));
  const cloud = () => props.run.kind === "cloud";
  const running = () => props.run.status === "running";
  const providerName = () => t(PROVIDER_LABEL[cloud() ? "cloud" : props.run.provider]);
  const modelLabel = () => (props.run.model ? shortModelLabel(props.run.provider, props.run.model) : null);
  const effortLabel = () => (props.run.effort ? t(REASONING_LABEL[props.run.effort]) : null);
  const locationLabel = () => t(cloud() ? "chat.workRun.location.cloud" : "chat.workRun.location.local");
  const locationDetail = () => t(cloud() ? "chat.workRun.location.cloudDetail" : "chat.workRun.location.localDetail");
  const subtitleTitle = () =>
    [providerName(), modelLabel(), effortLabel(), locationLabel()]
      .filter((part): part is string => part !== null)
      .join(" · ");
  const hasCollapsedSteps = () => props.run.steps.length > VISIBLE_STEPS_COLLAPSED;
  const olderSteps = () => props.run.steps.slice(0, -VISIBLE_STEPS_COLLAPSED);
  const recentSteps = () => (hasCollapsedSteps() ? props.run.steps.slice(-VISIBLE_STEPS_COLLAPSED) : props.run.steps);
  const olderStepsId = createUniqueId();
  const activity = () => props.run.activity ?? [];
  const leadingSteps = () => props.run.steps.filter((step) => LEADING_STEP_KINDS.has(step.kind));
  const trailingSteps = () => props.run.steps.filter((step) => !LEADING_STEP_KINDS.has(step.kind));
  const stepRow = (step: ConversationWorkRunStep) => (
    <li class="work-run-step" data-kind={step.kind}>
      <span class="work-run-step-provider">{providerName()}</span>
      <StepIcon kind={step.kind} />
      <span class="work-run-step-text">{stepText(t, step)}</span>
      <Show when={step.kind === "link" && props.onOpenLink && props.run.url}>
        {(url) => (
          <Button
            type="button"
            variant="link"
            size="sm"
            class="work-run-open"
            onClick={() => props.onOpenLink?.(url())}
          >
            {t("chat.workRun.openSession")}
            <ExternalLink data-icon="inline-end" aria-hidden="true" />
          </Button>
        )}
      </Show>
    </li>
  );
  return (
    <section
      class="work-run-card"
      data-status={props.run.status}
      aria-label={cardLabel(
        BUILDER_ROLE,
        t("chat.workRun.label", { provider: providerName(), title: props.run.title }),
      )}
    >
      <WorkCardHeader
        role={BUILDER_ROLE}
        provider={PROVIDER_LOGO[props.run.provider]}
        title={props.run.title}
        titleText={props.run.title}
        subtitleText={subtitleTitle()}
        subtitle={
          <>
            <span>{providerName()}</span>
            <Show when={modelLabel()}>
              {(model) => (
                <>
                  {" · "}
                  <span class="work-run-model">{model()}</span>
                </>
              )}
            </Show>
            <Show when={effortLabel()}>
              {(effort) => (
                <span class="work-run-effort">
                  {" · "}
                  {effort()}
                </span>
              )}
            </Show>
          </>
        }
        extra={
          <>
            <Badge
              variant={cloud() ? "primary-light" : "secondary"}
              class="work-run-location"
              data-location={cloud() ? "cloud" : "local"}
              title={locationDetail()}
            >
              <Show when={cloud()} fallback={<Monitor aria-hidden="true" />}>
                <Cloud aria-hidden="true" />
              </Show>
              {locationLabel()}
              <span class="sr-only">{locationDetail()}</span>
            </Badge>
            <Show when={planSteps()}>
              {(steps) => (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="work-run-plan-toggle"
                  aria-expanded={planOpen() ? "true" : "false"}
                  aria-controls={planId}
                  title={t(planOpen() ? "chat.liveWork.hidePlan" : "chat.liveWork.showPlan")}
                  onClick={() => setPlanOpen((open) => !open)}
                >
                  <StepsRingPill done={steps().done} total={steps().total} />
                  <span class="sr-only">{t(planOpen() ? "chat.liveWork.hidePlan" : "chat.liveWork.showPlan")}</span>
                </Button>
              )}
            </Show>
          </>
        }
        meters={
          <WorkRunMeters
            usage={props.run.usage}
            context={props.run.context}
            live={running()}
            plan={props.session}
            showFiveHourPercent={props.showFiveHourPercent}
          />
        }
        trace={<Show when={props.trace}>{(trace) => <WorkTraceButton trace={trace()} opener={traceOpener} />}</Show>}
        onMark={props.trace ? traceOpener.open : undefined}
        state={STATE[props.run.status]}
        status={statusText(t, props.run, elapsed(), workRunTimes(props.run, format.date, CLOCK_TIME))}
        statusTitle={timesTitle(t, props.run, workRunTimes(props.run, format.date, FULL_TIME))}
        action={
          <>
            <Show when={!cloud() && props.onOpenInMarionCode}>
              {(openInMarionCode) => (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="work-run-marion-code"
                  aria-label={t("chat.workCard.openInMarionCodeLabel")}
                  title={t("chat.workCard.openInMarionCodeLabel")}
                  onClick={() => openInMarionCode()(props.run.folder, props.run.marionCodeThreadId)}
                >
                  <SquareTerminal aria-hidden="true" />
                  {t("chat.workCard.openInMarionCode")}
                </Button>
              )}
            </Show>
            <Show when={running() && !cloud() && props.onStop}>
              {(stop) => (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  class="work-run-stop"
                  aria-label={t("chat.workRun.stopLabel")}
                  title={t("chat.workRun.stopLabel")}
                  disabled={stopping()}
                  onClick={() => {
                    setStopping(true);
                    stop()();
                  }}
                >
                  <Square aria-hidden="true" />
                  {t("chat.workRun.stop")}
                </Button>
              )}
            </Show>
          </>
        }
      />
      <Show when={props.run.plan && planSteps() ? props.run.plan : undefined}>
        {(plan) => (
          <WorkCardCollapse open={planOpen()} id={planId}>
            <LivePlanCard
              class="work-run-plan"
              summary={
                plan().explanation ??
                t("chat.taskList.summary", { done: planSteps()?.done ?? 0, total: planSteps()?.total ?? 0 })
              }
              items={workRunPlanItems(plan(), running())}
              activity={null}
            />
          </WorkCardCollapse>
        )}
      </Show>
      <Show when={running() && props.run.waitingForOwner}>
        {(request) => (
          <div class="work-run-waiting" role="status">
            <Hand class="work-run-step-icon" aria-hidden="true" />
            <span class="work-run-waiting-text">
              <strong>{t("chat.workRun.waiting")}</strong> {request()}
            </span>
            <Show when={props.onOpenInMarionCode}>
              {(openInMarionCode) => (
                <Button
                  type="button"
                  size="xs"
                  class="work-run-waiting-answer"
                  onClick={() => openInMarionCode()(props.run.folder, props.run.marionCodeThreadId)}
                >
                  {t("chat.workRun.waitingAnswer")}
                </Button>
              )}
            </Show>
          </div>
        )}
      </Show>
      <Show when={activity().length > 0}>
        <div class="work-run-feed" data-activity="">
          <ol class="work-run-steps">
            <For each={leadingSteps()} keyed={(step) => step.id}>
              {(step) => stepRow(step())}
            </For>
          </ol>
          <WorkRunActivityFeed activity={activity()} live={running()} />
          <ol class="work-run-steps">
            <For each={trailingSteps()} keyed={(step) => step.id}>
              {(step) => stepRow(step())}
            </For>
          </ol>
        </div>
      </Show>
      <Show when={activity().length === 0 && props.run.steps.length > 0}>
        <div class="work-run-feed">
          <Show when={hasCollapsedSteps()}>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              class="work-run-more"
              aria-expanded={stepsExpanded() ? "true" : "false"}
              aria-controls={olderStepsId}
              data-expanded={stepsExpanded() ? "" : undefined}
              onClick={() => setStepsExpanded((open) => !open)}
            >
              <span>
                {stepsExpanded()
                  ? t("chat.workRun.steps.showLess")
                  : t("chat.workRun.steps.showAll", { count: props.run.steps.length })}
              </span>
              <ChevronDown class="work-run-more-icon" aria-hidden="true" />
            </Button>
            <WorkCardCollapse open={stepsExpanded()} id={olderStepsId}>
              <ol class="work-run-steps">
                <For each={olderSteps()} keyed={(step) => step.id}>
                  {(step) => stepRow(step())}
                </For>
              </ol>
            </WorkCardCollapse>
          </Show>
          <ol class="work-run-steps">
            <For each={recentSteps()} keyed={(step) => step.id}>
              {(step) => stepRow(step())}
            </For>
          </ol>
        </div>
      </Show>
    </section>
  );
}
