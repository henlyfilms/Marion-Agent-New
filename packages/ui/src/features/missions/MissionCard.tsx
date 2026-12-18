import type { Mission, MissionAction } from "@marion/contracts/ipc";
import { missionEnded } from "@marion/contracts/ipc";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button } from "../../button";
import { Textarea } from "../../form";
import { ChevronDown, PanelRight, Pause, Play, Square } from "../../icons";
import { useText } from "../../text";
import { StepsRingPill } from "../conversation/StepsRingPill";
import { TaskMark } from "../conversation/TaskList";
import {
  MISSION_ENDED_TEXT,
  MISSION_STATE_LABEL,
  MISSION_STATE_TONE,
  missionClosedCount,
  missionItems,
  missionMinutesLeft,
} from "./mission-view";

export interface MissionCardProps {
  mission: Mission;
  now: number;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  onAction?: ((action: MissionAction) => void) | undefined;
  onAnswer?: ((answer: string) => Promise<boolean>) | undefined;
  onOpen?: (() => void) | undefined;
  compact?: boolean | undefined;
  class?: string;
}

const COMPACT_CRITERIA = 2;

const CRITERION_STATE_LABEL = {
  pending: "chat.taskList.state.pending",
  active: "chat.taskList.state.active",
  done: "chat.taskList.state.done",
} as const;

function useMissionMeta() {
  const { t, format } = useText();
  const timeLeft = (mission: Mission, now: number) => {
    const minutes = missionMinutesLeft(mission, now);
    if (minutes === 0) return t("mission.timeUp");
    const text =
      minutes < 60
        ? t("mission.minutes", { minutes })
        : t("mission.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
    return t("mission.timeLeft", { time: text });
  };
  const budget = (mission: Mission) =>
    mission.budget.kind === "tokens"
      ? t("mission.budgetTokens", {
          used: format.compact(mission.spent.tokens),
          limit: format.compact(mission.budget.limit),
        })
      : t("mission.budgetPercent", {
          used: format.number(mission.spent.planPercent, { maximumFractionDigits: 1 }),
          limit: format.number(mission.budget.limit, { maximumFractionDigits: 1 }),
        });
  const nextTurn = (mission: Mission, now: number) => {
    if (mission.state !== "running" || mission.nextTurnAt === null) return null;
    const at = Date.parse(mission.nextTurnAt);
    if (!Number.isFinite(at) || at <= now) return null;
    return t("mission.nextTurn", { time: format.date(at, { hour: "numeric", minute: "2-digit" }) });
  };
  return { timeLeft, budget, nextTurn };
}

function MissionActions(props: {
  mission: Mission;
  busy: boolean;
  onAction: ((action: MissionAction) => void) | undefined;
}) {
  const { t } = useText();
  const actions = (): readonly MissionAction[] => {
    switch (props.mission.state) {
      case "draft":
        return ["start"];
      case "running":
        return ["pause", "stop"];
      case "paused":
        return ["resume", "stop"];
      default:
        return [];
    }
  };
  const label = {
    start: "mission.action.start",
    pause: "mission.action.pause",
    resume: "mission.action.resume",
    stop: "mission.action.stop",
  } as const;
  return (
    <Show when={props.onAction && actions().length > 0}>
      <div class="mission-actions">
        <For each={actions()}>
          {(action) => (
            <Button
              type="button"
              size="sm"
              variant={action === "stop" ? "ghost" : action === "start" ? "default" : "outline"}
              disabled={props.busy}
              onClick={() => props.onAction?.(action)}
            >
              <Show when={action === "pause"}>
                <Pause aria-hidden="true" />
              </Show>
              <Show when={action === "start" || action === "resume"}>
                <Play aria-hidden="true" />
              </Show>
              <Show when={action === "stop"}>
                <Square aria-hidden="true" />
              </Show>
              {t(label[action])}
            </Button>
          )}
        </For>
      </div>
    </Show>
  );
}

function BlockedAnswer(props: MissionCardProps) {
  const { t } = useText();
  const answerId = createUniqueId();
  const [answer, setAnswer] = createSignal("");
  const send = async () => {
    const text = answer().trim();
    if (!text || !props.onAnswer) return;
    if (await props.onAnswer(text)) setAnswer("");
  };
  return (
    <>
      <Show when={props.onAnswer}>
        <label class="mission-answer-label" for={answerId}>
          {t("mission.blocked.answerLabel")}
        </label>
        <Textarea
          id={answerId}
          class="mission-answer"
          rows={2}
          value={answer()}
          placeholder={t("mission.blocked.answerPlaceholder")}
          onValueChange={setAnswer}
        />
      </Show>
      <div class="mission-actions mission-actions-blocked">
        <Show when={props.onAnswer}>
          <Button type="button" size="sm" disabled={props.busy || answer().trim() === ""} onClick={() => void send()}>
            {t("mission.blocked.send")}
          </Button>
        </Show>
        <Show when={props.onAction}>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.busy}
            onClick={() => props.onAction?.("resume")}
          >
            {t("mission.action.resume")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.busy}
            onClick={() => props.onAction?.("stop")}
          >
            {t("mission.action.stop")}
          </Button>
        </Show>
      </div>
    </>
  );
}

function MissionCriteria(props: { mission: Mission; evidence: boolean; id: string }) {
  const { t } = useText();
  const evidenceOf = (id: string) => props.mission.criteria.find((criterion) => criterion.id === id)?.evidence ?? null;
  return (
    <ol id={props.id} class="mission-criteria" aria-label={t("mission.editor.criteria")}>
      <For each={missionItems(props.mission)} keyed={(item) => item.id}>
        {(item) => (
          <li class="mission-criterion" data-state={item().state}>
            <span class="mission-criterion-mark" role="img" aria-label={t(CRITERION_STATE_LABEL[item().state])}>
              <TaskMark state={item().state} />
            </span>
            <span class="mission-criterion-body">
              <span class="mission-criterion-text" dir="auto">
                {item().label}
              </span>
              <Show when={props.evidence ? evidenceOf(item().id) : null}>
                {(evidence) => (
                  <span class="mission-criterion-evidence" dir="auto">
                    {t("mission.evidence", { text: evidence() })}
                  </span>
                )}
              </Show>
            </span>
          </li>
        )}
      </For>
    </ol>
  );
}

export function MissionCard(props: MissionCardProps) {
  const { t } = useText();
  const meta = useMissionMeta();
  const criteriaId = createUniqueId();
  const [expanded, setExpanded] = createSignal(false);
  const blocked = () => props.mission.state === "blocked";
  const ended = () => (missionEnded(props.mission.state) ? props.mission.state : null);
  const collapsible = () => props.compact === true && props.mission.criteria.length > COMPACT_CRITERIA;
  const criteriaShown = () => !collapsible() || expanded();
  const steps = () => (
    <StepsRingPill
      class="mission-card-steps"
      done={missionClosedCount(props.mission)}
      total={props.mission.criteria.length}
    />
  );
  return (
    <section
      class={["mission-card", props.class]}
      data-state={props.mission.state}
      data-compact={props.compact ? "" : undefined}
      aria-label={t("mission.titleOne")}
    >
      <header class="mission-card-header">
        <span class="mission-card-title">{t("mission.titleOne")}</span>
        <Show when={props.mission.state} keyed>
          {(state) => (
            <Badge variant={MISSION_STATE_TONE[state]} class="mission-state-badge">
              {t(MISSION_STATE_LABEL[state])}
            </Badge>
          )}
        </Show>
        <Show when={props.mission.proposedBy === "agent" && props.mission.state === "draft"}>
          <span class="mission-card-note">{t("mission.proposed")}</span>
        </Show>
        <span class="mission-card-tools">
          <Show when={collapsible()} fallback={steps()}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              class="mission-card-toggle"
              aria-expanded={expanded() ? "true" : "false"}
              aria-controls={criteriaId}
              aria-label={t(expanded() ? "mission.criteria.hide" : "mission.criteria.show")}
              onClick={() => setExpanded((open) => !open)}
            >
              {steps()}
              <ChevronDown class="mission-card-toggle-icon" aria-hidden="true" />
            </Button>
          </Show>
          <Show when={props.onOpen}>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              class="mission-card-open"
              aria-label={t("mission.action.open")}
              title={t("mission.action.open")}
              onClick={() => props.onOpen?.()}
            >
              <PanelRight aria-hidden="true" />
            </Button>
          </Show>
        </span>
      </header>
      <p class="mission-card-objective" dir="auto">
        {props.mission.objective}
      </p>
      <Show
        when={blocked()}
        fallback={
          <p class="mission-card-meta">
            <span class="mission-card-meta-items">
              <span>
                {ended() ? t("mission.turns", { count: props.mission.turns }) : meta.timeLeft(props.mission, props.now)}
              </span>
              <span>{meta.budget(props.mission)}</span>
              <Show when={meta.nextTurn(props.mission, props.now)}>{(next) => <span>{next()}</span>}</Show>
            </span>
          </p>
        }
      >
        <p class="mission-blocked-reason" dir="auto">
          {props.mission.blockedReason ?? t("mission.state.blocked")}
        </p>
      </Show>
      <Show when={criteriaShown()}>
        <MissionCriteria mission={props.mission} evidence={!props.compact} id={criteriaId} />
      </Show>
      <Show when={ended()}>
        {(state) => (
          <p class="mission-card-ending" data-complete={state() === "done" ? "" : undefined}>
            {t(props.mission.reportMissing ? "mission.ended.reportMissing" : MISSION_ENDED_TEXT[state()])}
          </p>
        )}
      </Show>
      <Show when={props.error}>
        {(error) => (
          <p class="mission-error" role="alert">
            {error()}
          </p>
        )}
      </Show>
      <Show
        when={blocked()}
        fallback={<MissionActions mission={props.mission} busy={props.busy === true} onAction={props.onAction} />}
      >
        <BlockedAnswer {...props} />
      </Show>
    </section>
  );
}
