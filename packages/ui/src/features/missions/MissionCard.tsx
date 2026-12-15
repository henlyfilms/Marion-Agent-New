import type { Mission, MissionAction } from "@marion/contracts/ipc";
import { missionEnded } from "@marion/contracts/ipc";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button } from "../../button";
import { Textarea } from "../../form";
import { Pause, Play, Square, TriangleAlert } from "../../icons";
import { useText } from "../../text";
import { ChatActionCard } from "../conversation/ChatActionCard";
import { LivePlanCard } from "../conversation/LivePlanCard";
import { StepsRingPill } from "../conversation/StepsRingPill";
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
  onAnswer?: ((answer: string) => void) | undefined;
  onOpen?: (() => void) | undefined;
  compact?: boolean | undefined;
  class?: string;
}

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

function MissionStateBadge(props: { mission: Mission }) {
  const { t } = useText();
  return (
    <Badge variant={MISSION_STATE_TONE[props.mission.state]} class="mission-state-badge">
      {t(MISSION_STATE_LABEL[props.mission.state])}
    </Badge>
  );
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
      case "blocked":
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

function BlockedMissionCard(props: MissionCardProps) {
  const { t } = useText();
  const answerId = createUniqueId();
  const [answer, setAnswer] = createSignal("");
  const send = () => {
    const text = answer().trim();
    if (!text) return;
    props.onAnswer?.(text);
    setAnswer("");
  };
  return (
    <ChatActionCard
      class={["mission-blocked-card", props.class].filter(Boolean).join(" ")}
      icon={<TriangleAlert />}
      eyebrow={t("mission.blocked.eyebrow")}
      title={props.mission.objective}
      onOpen={props.onOpen}
      openLabel={t("mission.action.open")}
      status={props.error ? { kind: "error", text: props.error } : undefined}
    >
      <p class="mission-blocked-reason" dir="auto">
        {props.mission.blockedReason ?? t("mission.state.blocked")}
      </p>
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
      <div class="mission-actions">
        <Show when={props.onAnswer}>
          <Button type="button" size="sm" disabled={props.busy || answer().trim() === ""} onClick={send}>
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
            <Play aria-hidden="true" />
            {t("mission.action.resume")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={props.busy}
            onClick={() => props.onAction?.("stop")}
          >
            <Square aria-hidden="true" />
            {t("mission.action.stop")}
          </Button>
        </Show>
      </div>
    </ChatActionCard>
  );
}

export function MissionCard(props: MissionCardProps) {
  const { t } = useText();
  const meta = useMissionMeta();
  const ended = () => (missionEnded(props.mission.state) ? props.mission.state : null);
  const endRow = () => {
    const state = ended();
    return state ? { text: t(MISSION_ENDED_TEXT[state]), complete: state === "done" } : null;
  };
  const evidence = () => props.mission.criteria.filter((criterion) => criterion.evidence !== null);
  return (
    <Show when={props.mission.state !== "blocked"} fallback={<BlockedMissionCard {...props} />}>
      <section class={["mission-card", props.class]} aria-label={t("mission.titleOne")}>
        <header class="mission-card-header">
          <span class="mission-card-title">{t("mission.titleOne")}</span>
          <MissionStateBadge mission={props.mission} />
          <Show when={props.mission.proposedBy === "agent" && props.mission.state === "draft"}>
            <span class="mission-card-note">{t("mission.proposed")}</span>
          </Show>
          <StepsRingPill
            class="mission-card-steps"
            done={missionClosedCount(props.mission)}
            total={props.mission.criteria.length}
          />
          <Show when={props.onOpen}>
            <Button type="button" size="xs" variant="ghost" class="mission-card-open" onClick={() => props.onOpen?.()}>
              {t("mission.action.open")}
            </Button>
          </Show>
        </header>
        <p class="mission-card-meta">
          <span>
            {ended() ? t("mission.turns", { count: props.mission.turns }) : meta.timeLeft(props.mission, props.now)}
          </span>
          <span aria-hidden="true">·</span>
          <span>{meta.budget(props.mission)}</span>
          <Show when={meta.nextTurn(props.mission, props.now)}>
            {(next) => (
              <>
                <span aria-hidden="true">·</span>
                <span>{next()}</span>
              </>
            )}
          </Show>
        </p>
        <LivePlanCard
          class="mission-plan"
          summary={props.mission.objective}
          items={missionItems(props.mission)}
          activity={null}
          end={endRow()}
        />
        <Show when={!props.compact && evidence().length > 0}>
          <ul class="mission-evidence">
            <For each={evidence()} keyed={(criterion) => criterion.id}>
              {(criterion) => (
                <li dir="auto">
                  <span class="mission-evidence-criterion">{criterion().text}</span>
                  <span class="mission-evidence-text">
                    {t("mission.evidence", { text: criterion().evidence ?? "" })}
                  </span>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={props.error}>
          {(error) => (
            <p class="mission-error" role="alert">
              {error()}
            </p>
          )}
        </Show>
        <MissionActions mission={props.mission} busy={props.busy === true} onAction={props.onAction} />
      </section>
    </Show>
  );
}
