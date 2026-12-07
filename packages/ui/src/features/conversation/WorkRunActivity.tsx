import type {
  ConversationWorkRunActivity,
  ConversationWorkRunActivityKind,
  ConversationWorkRunActivityStatus,
} from "@marion/contracts/ipc";
import type { AppTranslate } from "@marion/i18n";
import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import { Button } from "../../button";
import {
  Bot,
  ChevronRight,
  CircleX,
  FileText,
  Globe2,
  ListChecks,
  Pencil,
  Puzzle,
  Search,
  Square,
  SquareTerminal,
} from "../../icons";
import { useText } from "../../text";
import { ActivityShine } from "./ActivityShine";

type ToolKind = Exclude<ConversationWorkRunActivityKind, "note">;

export type WorkRunActivityBlock =
  | { kind: "note"; id: string; text: string }
  | { kind: "tools"; id: string; entries: readonly ConversationWorkRunActivity[] };

const KIND_ORDER: readonly ToolKind[] = ["command", "read", "edit", "search", "web", "agent", "plan", "other"];

function kindLabel(t: AppTranslate, kind: ToolKind, count: number): string {
  switch (kind) {
    case "command":
      return t("chat.workRun.activity.command", { count });
    case "read":
      return t("chat.workRun.activity.read", { count });
    case "edit":
      return t("chat.workRun.activity.edit", { count });
    case "search":
      return t("chat.workRun.activity.search", { count });
    case "web":
      return t("chat.workRun.activity.web", { count });
    case "agent":
      return t("chat.workRun.activity.agent", { count });
    case "plan":
      return t("chat.workRun.activity.plan");
    default:
      return t("chat.workRun.activity.other", { count });
  }
}

const VISIBLE_BLOCKS = 8;

export function workRunActivityBlocks(activity: readonly ConversationWorkRunActivity[]): WorkRunActivityBlock[] {
  const blocks: WorkRunActivityBlock[] = [];
  for (const entry of activity) {
    if (entry.kind === "note") {
      blocks.push({ kind: "note", id: entry.id, text: entry.detail });
      continue;
    }
    const last = blocks.at(-1);
    if (last?.kind === "tools") blocks[blocks.length - 1] = { ...last, entries: [...last.entries, entry] };
    else blocks.push({ kind: "tools", id: entry.id, entries: [entry] });
  }
  return blocks;
}

export function workRunToolsSummary(entries: readonly ConversationWorkRunActivity[], t: AppTranslate): string {
  const counts = new Map<ToolKind, number>();
  for (const entry of entries) if (entry.kind !== "note") counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
  return KIND_ORDER.flatMap((kind) => {
    const count = counts.get(kind);
    return count ? [kindLabel(t, kind, count)] : [];
  }).join(", ");
}

function toolLabel(t: AppTranslate, kind: ConversationWorkRunActivityKind): string {
  return kind === "note" ? "" : kindLabel(t, kind, 1);
}

function toolEntries(block: WorkRunActivityBlock): readonly ConversationWorkRunActivity[] | undefined {
  return block.kind === "tools" ? block.entries : undefined;
}

function noteText(block: WorkRunActivityBlock): string {
  return block.kind === "note" ? block.text : "";
}

function runningEntry(entries: readonly ConversationWorkRunActivity[]): ConversationWorkRunActivity | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.status === "running" && entry.detail !== "") return entry;
  }
  return undefined;
}

function failedCount(entries: readonly ConversationWorkRunActivity[]): number {
  return entries.filter((entry) => entry.status === "failed").length;
}

function KindIcon(props: { kind: ConversationWorkRunActivityKind; status: ConversationWorkRunActivityStatus }) {
  const icon = (): JSX.Element => {
    if (props.status === "failed") return <CircleX class="work-run-activity-icon" aria-hidden="true" />;
    if (props.status === "stopped") return <Square class="work-run-activity-icon" aria-hidden="true" />;
    switch (props.kind) {
      case "command":
        return <SquareTerminal class="work-run-activity-icon" aria-hidden="true" />;
      case "read":
        return <FileText class="work-run-activity-icon" aria-hidden="true" />;
      case "edit":
        return <Pencil class="work-run-activity-icon" aria-hidden="true" />;
      case "search":
        return <Search class="work-run-activity-icon" aria-hidden="true" />;
      case "web":
        return <Globe2 class="work-run-activity-icon" aria-hidden="true" />;
      case "agent":
        return <Bot class="work-run-activity-icon" aria-hidden="true" />;
      case "plan":
        return <ListChecks class="work-run-activity-icon" aria-hidden="true" />;
      default:
        return <Puzzle class="work-run-activity-icon" aria-hidden="true" />;
    }
  };
  return <>{icon()}</>;
}

function ToolsBlock(props: { entries: readonly ConversationWorkRunActivity[]; live: boolean }) {
  const { t } = useText();
  const listId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const failed = () => failedCount(props.entries);
  const running = () => (props.live ? runningEntry(props.entries) : undefined);
  const summary = () => workRunToolsSummary(props.entries, t);
  return (
    <li class="work-run-activity-tools" data-failed={failed() > 0 ? "" : undefined}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="work-run-activity-toggle"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? listId : undefined}
        data-expanded={open() ? "" : undefined}
        onClick={() => setOpen(!open())}
      >
        <ChevronRight class="work-run-activity-chevron" aria-hidden="true" />
        <span class="work-run-activity-summary">{summary()}</span>
        <Show when={failed() > 0}>
          <span class="work-run-activity-failed">{t("chat.workRun.activity.failed", { count: failed() })}</span>
        </Show>
        <Show when={running()}>
          {(entry) => (
            <span class="work-run-activity-current agent-activity-label">
              {entry().detail}
              <ActivityShine text={entry().detail} />
            </span>
          )}
        </Show>
      </Button>
      <Show when={open()}>
        <ol id={listId} class="work-run-activity-items">
          <For each={props.entries} keyed={(entry) => entry.id}>
            {(entry) => (
              <li class="work-run-activity-item" data-kind={entry().kind} data-status={entry().status}>
                <KindIcon kind={entry().kind} status={entry().status} />
                <span class="work-run-activity-detail" dir="auto">
                  {entry().detail || toolLabel(t, entry().kind)}
                </span>
                <Show when={entry().status === "failed"}>
                  <span class="work-run-activity-failed">{t("chat.workRun.activity.failedItem")}</span>
                </Show>
              </li>
            )}
          </For>
        </ol>
      </Show>
    </li>
  );
}

export function WorkRunActivityFeed(props: { activity: readonly ConversationWorkRunActivity[]; live: boolean }) {
  const { t } = useText();
  const [showEarlier, setShowEarlier] = createSignal(false);
  const blocks = () => workRunActivityBlocks(props.activity);
  const hidden = () => (showEarlier() ? 0 : Math.max(0, blocks().length - VISIBLE_BLOCKS));
  const shown = () => blocks().slice(hidden());
  return (
    <section class="work-run-activity" aria-label={t("chat.workRun.activity.list")}>
      <Show when={hidden() > 0}>
        <Button type="button" variant="ghost" size="xs" class="work-run-more" onClick={() => setShowEarlier(true)}>
          {t("chat.workRun.activity.earlier", { count: hidden() })}
        </Button>
      </Show>
      <ol class="work-run-activity-blocks">
        <For each={shown()} keyed={(block) => block.id}>
          {(block, index) => (
            <Show
              when={toolEntries(block())}
              fallback={
                <li class="work-run-activity-note" dir="auto">
                  {noteText(block())}
                </li>
              }
            >
              {(entries) => <ToolsBlock entries={entries()} live={props.live && index() === shown().length - 1} />}
            </Show>
          )}
        </For>
      </ol>
    </section>
  );
}
