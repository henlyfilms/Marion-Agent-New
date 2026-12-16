import { createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { Button } from "../../button";
import { ChevronRight } from "../../icons";
import { useText } from "../../text";
import { createClock, useDuration } from "./Subagents";
import { createTaskListPlayState, type TaskListItem, TaskMark } from "./TaskList";

export interface LiveActivityView {
  text: string;
  startedAt: number | null;
  command?: string | undefined;
  output?: string | undefined;
  lines?: readonly string[] | undefined;
}

export interface LiveActivityEnd {
  text: string;
  complete: boolean;
}

const DOT_MATRIX = [
  { index: 0, x: 4.5, y: 4.5 },
  { index: 1, x: 11.5, y: 4.5 },
  { index: 2, x: 11.5, y: 11.5 },
  { index: 3, x: 4.5, y: 11.5 },
] as const;

export function DotMatrixSpinner() {
  return (
    <svg viewBox="0 0 16 16" class="live-dots" aria-hidden="true">
      <g class="live-dots-matrix">
        <For each={DOT_MATRIX}>
          {(dot) => (
            <circle class="live-dots-dot" cx={dot.x} cy={dot.y} r="2.1" style={{ "--live-dot-index": dot.index }} />
          )}
        </For>
      </g>
    </svg>
  );
}

export interface LiveActivityRowProps {
  activity: LiveActivityView | null;
  end?: LiveActivityEnd | null | undefined;
  class?: string;
}

export function LiveActivityRow(props: LiveActivityRowProps) {
  const { t } = useText();
  const duration = useDuration();
  const panelId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const live = () => props.activity !== null;
  const now = createClock(live);
  const elapsed = () => {
    const startedAt = props.activity?.startedAt;
    if (startedAt === null || startedAt === undefined) return null;
    return duration(Math.max(0, now() - startedAt));
  };
  const lines = () => props.activity?.lines ?? [];
  return (
    <div
      class={["live-activity", props.class]}
      data-state={live() ? "live" : "ended"}
      data-open={live() && open() ? "" : undefined}
    >
      <Show
        when={props.activity}
        fallback={
          <Show when={props.end}>
            {(end) => (
              <p class="live-activity-row live-activity-ended">
                <span class="live-activity-glyph">
                  <TaskMark state={end().complete ? "done" : "pending"} />
                </span>
                <span class="live-activity-text" dir="auto">
                  {end().text}
                </span>
              </p>
            )}
          </Show>
        }
      >
        {(activity) => (
          <>
            <Button
              type="button"
              variant="ghost"
              class="live-activity-row"
              aria-expanded={open() ? "true" : "false"}
              aria-controls={panelId}
              onClick={() => setOpen((value) => !value)}
            >
              <span class="live-activity-glyph">
                <DotMatrixSpinner />
              </span>
              <span class="live-activity-text" dir="auto">
                {activity().text}
              </span>
              <Show when={elapsed()}>
                {(time) => (
                  <span class="live-activity-elapsed">
                    <span aria-hidden="true">{time()}</span>
                    <span class="sr-only">{t("chat.liveWork.elapsedLabel", { time: time() })}</span>
                  </span>
                )}
              </Show>
              <ChevronRight class="live-activity-chevron" aria-hidden="true" />
              <span class="sr-only">{t(open() ? "chat.liveWork.hideDetail" : "chat.liveWork.showDetail")}</span>
            </Button>
            <Show when={open()}>
              <section id={panelId} class="live-activity-detail" aria-label={t("chat.liveWork.detailLabel")}>
                <pre class="live-activity-command" dir="ltr">
                  {activity().command ?? activity().text}
                </pre>
                <Show
                  when={activity().output}
                  fallback={
                    <Show when={activity().command !== undefined}>
                      <p class="live-activity-no-output">{t("chat.liveWork.noOutput")}</p>
                    </Show>
                  }
                >
                  {(output) => (
                    <figure class="live-activity-output-frame">
                      <figcaption class="sr-only">{t("chat.liveWork.outputLabel")}</figcaption>
                      <pre class="live-activity-output" dir="ltr">
                        {output()}
                      </pre>
                    </figure>
                  )}
                </Show>
                <Show when={lines().length > 0}>
                  <ol class="live-activity-lines" aria-label={t("chat.liveWork.recentLabel")}>
                    <For each={lines()}>
                      {(line) => (
                        <li class="live-activity-line" dir="auto">
                          {line}
                        </li>
                      )}
                    </For>
                  </ol>
                </Show>
              </section>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

export interface LivePlanCardProps {
  summary: string;
  items: readonly TaskListItem[];
  activity: LiveActivityView | null;
  end?: LiveActivityEnd | null | undefined;
  class?: string;
}

const STATE_LABEL = {
  pending: "chat.taskList.state.pending",
  active: "chat.taskList.state.active",
  done: "chat.taskList.state.done",
} as const;

export function LivePlanCard(props: LivePlanCardProps) {
  const { t } = useText();
  const playState = createTaskListPlayState();
  const [settled, setSettled] = createSignal(false);
  onSettled(() => {
    setSettled(true);
  });
  const done = createMemo(() => props.items.filter((item) => item.state === "done").length);
  return (
    <div class={["live-plan", props.class]} style={{ "--task-list-play-state": playState() }}>
      <section
        class="live-plan-card"
        aria-label={t("chat.liveWork.planLabel", { done: done(), count: props.items.length })}
      >
        <p class="live-plan-summary" dir="auto">
          {props.summary}
        </p>
        <ol class="live-plan-steps">
          <For each={props.items} keyed={(item) => item.id}>
            {(item) => {
              const entering = settled();
              return (
                <li class="live-plan-step" data-state={item().state} data-enter={entering ? "" : undefined}>
                  <span class="live-plan-step-mark" role="img" aria-label={t(STATE_LABEL[item().state])}>
                    <TaskMark state={item().state} />
                  </span>
                  <span class="live-plan-step-text" dir="auto">
                    {item().label}
                  </span>
                </li>
              );
            }}
          </For>
        </ol>
      </section>
      <Show when={props.activity !== null || props.end}>
        <LiveActivityRow activity={props.activity} end={props.end} />
      </Show>
    </div>
  );
}
