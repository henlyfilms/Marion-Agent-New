import type { AgentProviderRef } from "@marion/contracts/agent-providers";
import type {
  AgentReasoningEffort,
  AgentStepActivity,
  ConversationWorkRunContext,
  ConversationWorkRunUsage,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { Button } from "../../button";
import { REASONING_LABEL } from "../../components/ProviderModelPicker";
import type { AgentProfile } from "../../data";
import { ChevronDown } from "../../icons";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { WorkRunMeters, type WorkRunPlanUsage } from "../usage/WorkRunMeters";
import { ActivityShine } from "./ActivityShine";
import {
  type AgentStep,
  AgentStepList,
  type AgentStepsTrace,
  createWorkTraceOpener,
  WorkTraceButton,
} from "./AgentSteps";
import { shortModelLabel } from "./short-model-label";
import {
  useWorkCardLabel,
  WorkCardCollapse,
  WorkCardHeader,
  workCardProviderLogo,
  workCardProviderName,
  workCardSubtitle,
} from "./WorkCard";

export const AGENT_ACTIVITY_LABELS = [
  "Working on it…",
  "Thinking it through…",
  "Connecting the dots…",
  "Checking the details…",
  "Putting the answer together…",
  "Making sense of it…",
  "One step at a time…",
  "Tiny gears are turning…",
  "Consulting the inner council…",
  "Cooking up something useful…",
] as const;

const FACTUAL_ACTIVITY_LABELS = AGENT_ACTIVITY_LABELS.slice(0, 7);
const PLAYFUL_ACTIVITY_LABELS = AGENT_ACTIVITY_LABELS.slice(7);

export type AgentActivityLabel = (typeof AGENT_ACTIVITY_LABELS)[number];

const AGENT_ACTIVITY_LABEL_KEYS = {
  "Working on it…": "chat.activity.workingOnIt",
  "Thinking it through…": "chat.activity.thinking",
  "Connecting the dots…": "chat.activity.connectingDots",
  "Checking the details…": "chat.activity.checkingDetails",
  "Putting the answer together…": "chat.activity.puttingTogether",
  "Making sense of it…": "chat.activity.makingSense",
  "One step at a time…": "chat.activity.oneStep",
  "Tiny gears are turning…": "chat.activity.tinyGears",
  "Consulting the inner council…": "chat.activity.innerCouncil",
  "Cooking up something useful…": "chat.activity.cookingUp",
} as const satisfies Record<AgentActivityLabel, AppTextKey>;

export function agentActivityLabelKey(label: AgentActivityLabel): AppTextKey {
  return AGENT_ACTIVITY_LABEL_KEYS[label];
}

export function nextAgentActivityLabel(
  previous?: AgentActivityLabel,
  random: () => number = Math.random,
): AgentActivityLabel {
  return pickActivityLabel(previous, random);
}

const ELAPSED_VISIBLE_AFTER_MS = 5_000;
const PLAIN_ELAPSED_VISIBLE_AFTER_MS = 60_000;

export interface LiveWorkRuntime {
  provider: AgentProviderRef;
  model: string;
  reasoningEffort?: AgentReasoningEffort | undefined;
  providerName?: string | undefined;
  modelLabel?: string | undefined;
  customEndpoint?: boolean | undefined;
}

export function shouldRenderWorkCard(
  steps?: readonly AgentStep[] | null,
  runtime?: LiveWorkRuntime | null | undefined,
): boolean {
  return (steps?.length ?? 0) > 0 || Boolean(runtime);
}

export function formatLiveWorkElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000));
  const seconds = total % 60;
  if (total < 60) return `${seconds}s`;
  const minutes = Math.floor(total / 60);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

export function AgentActivityIndicator(props: {
  trace?: AgentStepsTrace | undefined;
  agent: AgentProfile | undefined;
  detail?: string | null;
  label: AgentActivityLabel;
  phase?: "active" | "exiting";
  since?: number;
  startedAt?: number | undefined;
  runtime?: LiveWorkRuntime | null | undefined;
  steps?: readonly AgentStep[] | undefined;
  stepsOpenByDefault?: boolean | undefined;
  waitingFor?: string | null | undefined;
  plain?: boolean | undefined;
  outputShown?: boolean | undefined;
  activity?: AgentStepActivity | null | undefined;
  context?: ConversationWorkRunContext | null | undefined;
  usage?: ConversationWorkRunUsage | null | undefined;
  plan?: WorkRunPlanUsage | null | undefined;
}) {
  const { t, format } = useText();
  let reviewDetail: string | null | undefined;
  const detail = createMemo<string | null | undefined>((previous) => {
    if (!props.plain) return props.detail;
    if (props.activity === "reviewing") reviewDetail = props.detail;
    return previous && props.detail && props.detail === reviewDetail ? previous : props.detail;
  });
  const label = () => {
    const provider = props.waitingFor;
    if (provider) return t("chat.activity.waitingFor", { provider });
    return detail() ?? t(agentActivityLabelKey(props.label));
  };
  const plainGeneralLabel = () => props.plain && !props.waitingFor && !detail();
  const shownLabel = () => (plainGeneralLabel() && props.outputShown ? null : label());
  const statusLabel = () => {
    const name = props.agent?.name ?? t("chat.activity.agentFallback");
    const provider = props.waitingFor;
    return provider
      ? t("chat.activity.waitingStatus", { name, provider })
      : t("chat.activity.status", { name, label: label() });
  };
  const mood = () => (props.waitingFor ? "connecting" : "working");
  const waiting = () => (props.waitingFor ? "true" : undefined);
  const plain = () => (props.plain ? "true" : undefined);
  const avatarActivity = () => (props.plain && !props.waitingFor ? (props.activity ?? null) : undefined);
  const workCard = createMemo<boolean>(
    (previous) => previous === true || shouldRenderWorkCard(props.steps, props.runtime),
  );
  const elapsedMs = createElapsed(() => (props.phase === "exiting" ? undefined : props.since));
  const turnElapsedMs = createElapsed(() => (props.phase === "exiting" ? undefined : (props.startedAt ?? props.since)));
  const elapsed = createMemo(() => {
    const ms = elapsedMs();
    if (ms < (props.plain ? PLAIN_ELAPSED_VISIBLE_AFTER_MS : ELAPSED_VISIBLE_AFTER_MS)) return null;
    if (props.plain && (plainGeneralLabel() || (!props.waitingFor && detail() !== props.detail))) return null;
    const total = Math.floor(ms / 1_000);
    const seconds = format.number(total % 60, { style: "unit", unit: "second", unitDisplay: "narrow" });
    if (total < 60) return seconds;
    const minutes = format.number(Math.floor(total / 60), { style: "unit", unit: "minute", unitDisplay: "narrow" });
    return `${minutes} ${seconds}`;
  });
  const liveElapsed = createMemo<number>((previous) => (props.phase === "exiting" ? (previous ?? 0) : turnElapsedMs()));
  return (
    <div
      class="agent-activity-entry"
      data-state={props.phase ?? "active"}
      data-waiting={waiting()}
      data-plain={plain()}
      data-work-card={workCard() ? "true" : undefined}
    >
      <span class="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label={statusLabel()} />
      <Show
        when={workCard()}
        fallback={
          <AgentActivityBody live={props.phase !== "exiting"}>
            <AgentAvatar agent={props.agent} mood={mood()} activity={avatarActivity()} class="agent-activity-avatar" />
            <Show
              when={plain()}
              fallback={
                <Show when={shownLabel()}>
                  {(text) => (
                    <span class="agent-activity-label">
                      {text()}
                      <ActivityShine text={text()} />
                    </span>
                  )}
                </Show>
              }
            >
              <Show when={shownLabel()} keyed>
                {(text) => (
                  <span class="agent-activity-label">
                    {text}
                    <ActivityShine text={text} />
                  </span>
                )}
              </Show>
            </Show>
            <Show when={elapsed()}>{(time) => <span class="agent-activity-elapsed">{time()}</span>}</Show>
          </AgentActivityBody>
        }
      >
        <div class="agent-activity-card-slot">
          <LiveWorkCard
            agent={props.agent}
            runtime={props.runtime}
            label={label()}
            steps={props.steps ?? []}
            stepsOpenByDefault={props.stepsOpenByDefault}
            live={props.phase !== "exiting"}
            elapsed={formatLiveWorkElapsed(liveElapsed())}
            trace={props.trace}
            context={props.context}
            usage={props.usage}
            plan={props.plan}
          />
        </div>
      </Show>
    </div>
  );
}

function LiveWorkCard(props: {
  agent: AgentProfile | undefined;
  runtime: LiveWorkRuntime | null | undefined;
  label: string;
  steps: readonly AgentStep[];
  stepsOpenByDefault: boolean | undefined;
  live: boolean;
  elapsed: string;
  trace: AgentStepsTrace | undefined;
  context: ConversationWorkRunContext | null | undefined;
  usage: ConversationWorkRunUsage | null | undefined;
  plan: WorkRunPlanUsage | null | undefined;
}) {
  const { t } = useText();
  const cardLabel = useWorkCardLabel();
  const stepsId = createUniqueId();
  const traceOpener = createWorkTraceOpener();
  const [stepsChoice, setStepsChoice] = createSignal<boolean>();
  const hasSteps = () => props.steps.length > 0;
  const stepsOpen = () => hasSteps() && (stepsChoice() ?? props.stepsOpenByDefault === true);
  const runtime = (): LiveWorkRuntime | undefined => props.runtime ?? props.agent;
  const role = () => ({ kind: "reporter" as const, agent: props.agent });
  const subtitleText = () => {
    const current = runtime();
    if (!current) return "";
    const named = props.runtime ?? undefined;
    return workCardSubtitle([
      named?.providerName ?? workCardProviderName(current.provider),
      named?.modelLabel ?? shortModelLabel(current.provider, current.model),
      current.reasoningEffort ? t(REASONING_LABEL[current.reasoningEffort]) : null,
    ]);
  };
  return (
    <section
      class="work-run-card agent-activity-card"
      data-status="running"
      aria-label={cardLabel(role(), t("chat.activity.current"))}
    >
      <WorkCardHeader
        role={role()}
        provider={workCardProviderLogo(runtime()?.provider)}
        title={
          <span class="agent-activity-label">
            {props.label}
            <ActivityShine text={props.label} />
          </span>
        }
        titleText={props.label}
        subtitle={subtitleText()}
        subtitleText={subtitleText()}
        meters={
          <WorkRunMeters
            usage={props.usage ?? null}
            context={props.context}
            live={props.live}
            plan={props.plan}
            showFiveHourPercent
            size="sm"
          />
        }
        trace={<Show when={props.trace}>{(trace) => <WorkTraceButton trace={trace()} opener={traceOpener} />}</Show>}
        onMark={props.trace ? traceOpener.open : undefined}
        state="running"
        status={t("chat.workRun.status.running", { time: props.elapsed })}
        toggle={{
          expanded: stepsOpen(),
          controls: stepsId,
          label: stepsOpen() ? t("chat.steps.hide") : t("chat.steps.show"),
          disabled: !hasSteps(),
          onActivate: () => setStepsChoice(!stepsOpen()),
        }}
      />
      <WorkCardCollapse open={stepsOpen()} id={stepsId}>
        <AgentStepList steps={props.steps} live={props.live} />
      </WorkCardCollapse>
    </section>
  );
}

export function AgentActivityBody(props: {
  class?: string;
  steps?: readonly AgentStep[] | undefined;
  stepsOpenByDefault?: boolean | undefined;
  live: boolean;
  children: JSX.Element;
}) {
  const { t } = useText();
  const stepsId = createUniqueId();
  const [stepsChoice, setStepsChoice] = createSignal<boolean>();
  const hasSteps = () => (props.steps?.length ?? 0) > 0;
  const stepsOpen = () => hasSteps() && (stepsChoice() ?? props.stepsOpenByDefault === true);
  createEffect(hasSteps, (has) => {
    if (!has) setStepsChoice(undefined);
  });
  return (
    <div class="agent-activity-body" data-work-card={hasSteps() ? "true" : undefined}>
      <section
        class={props.class ? `agent-activity-content ${props.class}` : "agent-activity-content"}
        aria-label={t("chat.activity.current")}
      >
        {props.children}
        <Show when={hasSteps()}>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            class="agent-steps-toggle"
            aria-expanded={stepsOpen() ? "true" : "false"}
            aria-controls={stepsOpen() ? stepsId : undefined}
            aria-label={stepsOpen() ? t("chat.steps.hide") : t("chat.steps.show")}
            onClick={() => setStepsChoice(!stepsOpen())}
          >
            <ChevronDown class="agent-steps-chevron" aria-hidden="true" />
          </Button>
        </Show>
      </section>
      <Show when={hasSteps()}>
        <WorkCardCollapse open={stepsOpen()} id={stepsId}>
          <div class="agent-activity-steps">
            <AgentStepList steps={props.steps ?? []} live={props.live} />
          </div>
        </WorkCardCollapse>
      </Show>
    </div>
  );
}

function createElapsed(since: () => number | undefined) {
  const [now, setNow] = createSignal(Date.now());
  createEffect(
    () => since(),
    (from) => {
      if (from === undefined) return;
      setNow(Date.now());
      const clock = window.setInterval(() => setNow(Date.now()), 1_000);
      return () => window.clearInterval(clock);
    },
  );
  return createMemo(() => {
    const from = since();
    return from === undefined ? 0 : Math.max(0, now() - from);
  });
}

function pickDifferent<T>(items: readonly T[], previous: T | undefined, random: () => number): T {
  const choices = previous === undefined ? items : items.filter((item) => item !== previous);
  const value = random();
  const normalized = Number.isFinite(value) ? Math.min(Math.max(value, 0), 0.999_999) : 0;
  const selected = choices[Math.floor(normalized * choices.length)];
  if (selected === undefined) throw new Error("Agent activity options are empty.");
  return selected;
}

function pickActivityLabel(previous: AgentActivityLabel | undefined, random: () => number): AgentActivityLabel {
  const tone = random();
  const pool = Number.isFinite(tone) && tone >= 0.7 ? PLAYFUL_ACTIVITY_LABELS : FACTUAL_ACTIVITY_LABELS;
  return pickDifferent(pool, previous, random);
}
