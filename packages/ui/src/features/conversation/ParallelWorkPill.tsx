import { createMemo, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { Button, IconButton } from "../../button";
import { ChevronRight, Code } from "../../icons";
import { useText } from "../../text";
import { ActivityShine } from "./ActivityShine";
import { DotMatrixSpinner } from "./LivePlanCard";
import { createClock, timeOf, useDuration } from "./Subagents";

type ParallelWorkerKind = "subagent" | "builder";

export interface ParallelWorker {
  id: string;
  kind: ParallelWorkerKind;
  title: string;
  startedAt: string;
  detail: string | null;
  threadId?: string | undefined;
}

export interface ParallelWorkPillProps {
  workers: readonly ParallelWorker[];
  onOpenWorker: (worker: ParallelWorker) => void;
  onOpenThread?: ((worker: ParallelWorker) => void) | undefined;
  class?: string;
}

const KIND_LABEL = {
  subagent: "chat.liveWork.kind.subagent",
  builder: "chat.liveWork.kind.builder",
} as const;

export function ParallelWorkPill(props: ParallelWorkPillProps) {
  const { t } = useText();
  const duration = useDuration();
  const listId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  const now = createClock(() => props.workers.length > 0);
  const label = createMemo(() => {
    const builders = props.workers.filter((worker) => worker.kind === "builder").length;
    const subagents = props.workers.length - builders;
    if (builders === 0) return t("chat.liveWork.subagentsRunning", { count: subagents });
    if (subagents === 0) return t("chat.liveWork.buildersRunning", { count: builders });
    return t("chat.liveWork.workersRunning", { count: props.workers.length });
  });
  onSettled(() => {
    const closeOutside = (event: PointerEvent) => {
      if (!open() || !root || !(event.target instanceof Node) || root.contains(event.target)) return;
      setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !open() || !root || !(event.target instanceof Node) || !root.contains(event.target))
        return;
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  });
  const openWorker = (worker: ParallelWorker) => {
    setOpen(false);
    props.onOpenWorker(worker);
  };
  return (
    <div ref={root} class={["parallel-work", props.class]} data-open={open() ? "" : undefined}>
      <Button
        type="button"
        variant="ghost"
        class="parallel-work-pill no-drag"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span class="parallel-work-label agent-activity-label">
          {label()}
          <ActivityShine text={label()} />
        </span>
        <ChevronRight class="parallel-work-chevron" aria-hidden="true" />
      </Button>
      <Show when={open()}>
        <ul id={listId} class="parallel-work-list" aria-label={t("chat.liveWork.workersLabel")}>
          <For each={props.workers} keyed={(worker) => worker.id}>
            {(worker) => (
              <li class="parallel-work-item" data-kind={worker().kind}>
                <Button
                  type="button"
                  variant="ghost"
                  class="parallel-work-row"
                  aria-label={t("chat.liveWork.openWorker", {
                    title: worker().title,
                    kind: t(KIND_LABEL[worker().kind]),
                  })}
                  onClick={() => openWorker(worker())}
                >
                  <span class="parallel-work-glyph">
                    <DotMatrixSpinner />
                  </span>
                  <span class="parallel-work-copy">
                    <span class="parallel-work-title" dir="auto">
                      {worker().title}
                    </span>
                    <span class="parallel-work-detail" dir="auto">
                      {worker().detail ?? t(KIND_LABEL[worker().kind])}
                    </span>
                  </span>
                  <span class="parallel-work-elapsed">
                    {duration(Math.max(0, now() - timeOf(worker().startedAt, now())))}
                  </span>
                </Button>
                <Show when={worker().threadId ? props.onOpenThread : undefined}>
                  {(openThread) => (
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      class="parallel-work-thread"
                      label={t("chat.workCard.openInMarionCodeLabel")}
                      onClick={() => {
                        setOpen(false);
                        openThread()(worker());
                      }}
                    >
                      <Code aria-hidden="true" />
                    </IconButton>
                  )}
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
