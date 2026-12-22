import { ProviderLogo } from "@marion/brand";
import {
  EXTERNAL_SESSION_APPS,
  type ExternalSession,
  type ExternalSessionApp,
  type ExternalSessionList,
  type ExternalSessionMessage,
  type ExternalSessionTranscript,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  ArrowLeft,
  ArrowUp,
  Button,
  ChevronDown,
  ExternalLink,
  IconButton,
  Input,
  RefreshCw,
  SlidingTabs,
  Square,
  SquareTerminal,
  Textarea,
} from "@marion/ui";
import { createEffect, createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { MarkdownMessageText } from "../conversation/MarkdownMessageText";
import { createClock } from "../conversation/Subagents";
import { shortModelLabel } from "../conversation/short-model-label";
import {
  type ExternalSessionFilters,
  externalSessionFolder,
  externalSessionIsLive,
  shownExternalSessions,
} from "./external-session-view";
import { ALL } from "./session-list-view";

export interface ExternalSessionsProps {
  phase: "loading" | "ready" | "error";
  list: ExternalSessionList | null;
  filters: ExternalSessionFilters;
  selectedId: string | null;
  transcript: ExternalSessionTranscript | null;
  transcriptFailed: boolean;
  draft: string;
  sending: boolean;
  sendError: string | null;
  onFiltersChange: (filters: ExternalSessionFilters) => void;
  onSelect: (id: string | null) => void;
  onDraftChange: (text: string) => void;
  onSend: (copy: boolean) => void;
  onStop: () => void;
  onEarlier: () => void;
  onOpenApp: () => void;
  onOpenLink: (url: string) => void;
  onClaudeReplies: (on: boolean) => void;
  onRetry: () => void;
}

const APP_NAME = {
  claude: "app.externalSessions.app.claude",
  codex: "app.externalSessions.app.codex",
  antigravity: "app.externalSessions.app.antigravity",
} as const satisfies Record<ExternalSessionApp, AppTextKey>;

const STATUS_TEXT = {
  working: "app.externalSessions.status.working",
  waiting: "app.externalSessions.status.waiting",
  idle: "app.externalSessions.status.open",
} as const satisfies Record<ExternalSession["status"], AppTextKey>;

const NEAR_END = 80;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function canReply(session: ExternalSession): boolean {
  return session.reply === "send" || session.reply === "queue";
}

function canCopy(session: ExternalSession): boolean {
  return session.reply === "connect" || session.reply === "restart";
}

export function ExternalSessions(props: ExternalSessionsProps) {
  const { t } = useText();
  const now = createClock(() => true);
  const shown = createMemo(() => shownExternalSessions(props.list?.sessions ?? [], props.filters));
  const apps = () => EXTERNAL_SESSION_APPS.filter((app) => props.list?.apps.includes(app));
  const change = (patch: Partial<ExternalSessionFilters>) => props.onFiltersChange({ ...props.filters, ...patch });
  const selected = () =>
    props.list?.sessions.find(({ id }) => id === props.selectedId) ??
    (props.transcript?.session.id === props.selectedId ? props.transcript?.session : undefined);
  const group = (label: AppTextKey, sessions: () => ExternalSession[]) => (
    <Show when={sessions().length > 0}>
      <h3 class="external-sessions-group">{t(label)}</h3>
      <ul class="external-sessions-rows" aria-label={t(label)}>
        <For each={sessions()} keyed={(session) => session.id}>
          {(session) => (
            <SessionItem
              session={session()}
              now={now()}
              selected={session().id === props.selectedId}
              onSelect={() => props.onSelect(session().id)}
            />
          )}
        </For>
      </ul>
    </Show>
  );
  return (
    <div class="external-sessions" data-selected={selected() ? "" : undefined}>
      <div class="external-sessions-side">
        <div class="external-sessions-tools">
          <Show when={apps().length > 1}>
            <SlidingTabs.Root
              value={props.filters.app}
              onChange={(value: string) => {
                const app = value === ALL ? ALL : EXTERNAL_SESSION_APPS.find((candidate) => candidate === value);
                if (app) change({ app });
              }}
            >
              <SlidingTabs.List class="external-sessions-apps" aria-label={t("app.externalSessions.apps")}>
                <SlidingTabs.Trigger value={ALL}>{t("app.externalSessions.app.all")}</SlidingTabs.Trigger>
                <For each={apps()}>
                  {(app) => <SlidingTabs.Trigger value={app}>{t(APP_NAME[app])}</SlidingTabs.Trigger>}
                </For>
              </SlidingTabs.List>
            </SlidingTabs.Root>
          </Show>
          <div class="external-sessions-search">
            <Input
              type="search"
              value={props.filters.query}
              placeholder={t("app.externalSessions.search")}
              aria-label={t("app.externalSessions.search")}
              onInput={(event) => change({ query: event.currentTarget.value })}
            />
            <IconButton
              variant="ghost"
              label={t(
                props.filters.terminal ? "app.externalSessions.terminal.hide" : "app.externalSessions.terminal.show",
              )}
              aria-pressed={props.filters.terminal ? "true" : "false"}
              class="external-sessions-terminal"
              onClick={() => change({ terminal: !props.filters.terminal })}
            >
              <SquareTerminal />
            </IconButton>
          </div>
        </div>
        <div class="external-sessions-list">
          <Switch>
            <Match when={props.phase === "loading" && !props.list}>
              <div class="sessions-skeleton" aria-hidden="true">
                <For each={[0, 1, 2, 3, 4]}>{() => <span />}</For>
              </div>
            </Match>
            <Match when={props.phase === "error" && !props.list}>
              <div class="sessions-empty" role="alert">
                <p class="sessions-empty-title">{t("app.sessions.error")}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => props.onRetry()}>
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                  {t("app.sessions.retry")}
                </Button>
              </div>
            </Match>
            <Match when={shown().live.length + shown().recent.length === 0}>
              <div class="sessions-empty">
                <p class="sessions-empty-title">
                  {t(apps().length === 0 ? "app.externalSessions.empty.noApps" : "app.sessions.empty.filtered")}
                </p>
                <p class="sessions-empty-detail">{t("app.externalSessions.empty.detail")}</p>
              </div>
            </Match>
            <Match when={true}>
              {group("app.externalSessions.group.live", () => shown().live)}
              {group("app.externalSessions.group.recent", () => shown().recent)}
            </Match>
          </Switch>
          <Show when={props.list}>
            <p class="external-sessions-note">{t("app.externalSessions.cloudNote")}</p>
          </Show>
        </div>
      </div>
      <Show
        when={selected()}
        fallback={
          <div class="external-session external-session-none">
            <p class="sessions-empty-title">{t("app.externalSessions.none.title")}</p>
            <p class="sessions-empty-detail">{t("app.externalSessions.none.detail")}</p>
          </div>
        }
      >
        {(session) => <SessionView {...props} session={session()} />}
      </Show>
    </div>
  );
}

function AppLogo(props: { session: ExternalSession }) {
  return (
    <span class="session-row-logo" data-provider={props.session.app}>
      <ProviderLogo provider={props.session.app} class="session-row-provider" />
      <Show when={externalSessionIsLive(props.session)}>
        <span class="session-row-live external-session-live" data-status={props.session.status} aria-hidden="true" />
      </Show>
    </span>
  );
}

function SessionItem(props: { session: ExternalSession; now: number; selected: boolean; onSelect: () => void }) {
  const { t } = useText();
  const ago = () => {
    const elapsed = Math.max(0, props.now - props.session.updatedAt);
    if (elapsed < MINUTE) return t("app.sessions.ago.now");
    if (elapsed < HOUR) return t("app.sessions.ago.minutes", { count: Math.floor(elapsed / MINUTE) });
    if (elapsed < DAY) return t("app.sessions.ago.hours", { count: Math.floor(elapsed / HOUR) });
    return t("app.sessions.ago.days", { count: Math.floor(elapsed / DAY) });
  };
  const state = () => (externalSessionIsLive(props.session) ? t(STATUS_TEXT[props.session.status]) : ago());
  const place = () => [state(), externalSessionFolder(props.session)].filter(Boolean).join(" · ");
  return (
    <li>
      <Button
        type="button"
        variant="ghost"
        class="external-session-item"
        aria-current={props.selected ? "true" : undefined}
        onClick={() => props.onSelect()}
      >
        <AppLogo session={props.session} />
        <span class="session-row-text">
          <span class="session-row-title-text external-session-title">
            {props.session.title ?? t("app.externalSessions.untitled")}
          </span>
          <span class="session-row-meta" data-status={props.session.status}>
            {place()}
          </span>
        </span>
      </Button>
    </li>
  );
}

function SessionView(props: ExternalSessionsProps & { session: ExternalSession }) {
  const { t } = useText();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  let atEnd = true;
  let shownId: string | null = null;
  const transcript = () => (props.transcript?.session.id === props.session.id ? props.transcript : null);
  createEffect(
    () => [scroller(), transcript(), props.session.id] as const,
    ([element, current, id]) => {
      if (!element || !current) return;
      if (shownId !== id) atEnd = true;
      shownId = id;
      if (atEnd) element.scrollTop = element.scrollHeight;
    },
  );
  const model = () => props.session.model && shortModelLabel(props.session.app, props.session.model);
  const facts = () => [t(APP_NAME[props.session.app]), model(), props.session.folder].filter(Boolean).join(" · ");
  return (
    <section class="external-session" aria-label={props.session.title ?? t("app.externalSessions.untitled")}>
      <header class="external-session-header">
        <IconButton
          class="external-session-back"
          variant="ghost"
          label={t("app.externalSessions.back")}
          onClick={() => props.onSelect(null)}
        >
          <ArrowLeft />
        </IconButton>
        <AppLogo session={props.session} />
        <div class="session-row-text">
          <h3 class="session-row-title-text external-session-title">
            {props.session.title ?? t("app.externalSessions.untitled")}
          </h3>
          <span class="session-row-meta" title={props.session.folder ?? undefined}>
            {facts()}
          </span>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenApp()}>
          {t("app.externalSessions.openApp", { app: t(APP_NAME[props.session.app]) })}
          <ExternalLink data-icon="inline-end" aria-hidden="true" />
        </Button>
      </header>
      <div
        class="external-session-messages"
        ref={setScroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
        }}
      >
        <Show when={props.transcriptFailed && !transcript()}>
          <p class="external-session-notice" role="alert">
            {t("app.externalSessions.readFailed")}
          </p>
        </Show>
        <Show when={transcript()?.earlier}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="external-session-earlier"
            onClick={() => props.onEarlier()}
          >
            {t("app.externalSessions.earlier")}
          </Button>
        </Show>
        <For each={transcript()?.messages ?? []} keyed={(message) => message.id}>
          {(message) => <SessionMessage message={message()} onOpenLink={props.onOpenLink} />}
        </For>
        <Show when={transcript() && transcript()?.messages.length === 0}>
          <p class="external-session-notice">{t("app.externalSessions.noMessages")}</p>
        </Show>
        <Show when={props.session.status === "working"}>
          <p class="external-session-working" role="status">
            <span class="sessions-live-dot" aria-hidden="true" />
            {t("app.externalSessions.status.working")}
          </p>
        </Show>
      </div>
      <SessionReply {...props} error={props.sendError ?? transcript()?.error ?? null} />
    </section>
  );
}

function SessionMessage(props: { message: ExternalSessionMessage; onOpenLink: (url: string) => void }) {
  return (
    <Show when={props.message.role !== "tool"} fallback={<ToolSteps text={props.message.text} />}>
      <div class="external-message" data-role={props.message.role}>
        <MarkdownMessageText
          body={props.message.text}
          agents={[]}
          onSelectAgent={() => undefined}
          imagesAsLinks
          onOpenLink={props.onOpenLink}
        />
      </div>
    </Show>
  );
}

function ToolSteps(props: { text: string }) {
  const { t } = useText();
  const stepsId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const steps = () => props.text.split("\n");
  return (
    <div class="external-steps" data-open={open() ? "" : undefined}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="external-steps-toggle"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={stepsId}
        onClick={() => setOpen(!open())}
      >
        <ChevronDown class="session-row-chevron" aria-hidden="true" />
        {t("app.externalSessions.steps", { count: steps().length })}
        <span class="external-steps-last">{steps().at(-1)}</span>
      </Button>
      <div class="external-steps-all" id={stepsId} inert={open() ? undefined : true}>
        <ul>
          <Show when={open()}>
            <For each={steps()}>{(step) => <li>{step}</li>}</For>
          </Show>
        </ul>
      </div>
    </div>
  );
}

function SessionReply(props: ExternalSessionsProps & { session: ExternalSession; error: string | null }) {
  const { t } = useText();
  const hintId = createUniqueId();
  const hint = () => {
    const app = t(APP_NAME[props.session.app]);
    switch (props.session.reply) {
      case "send":
        return t("app.externalSessions.hint.send", { app });
      case "queue":
        return t("app.externalSessions.hint.queue", { app });
      case "connect":
        return t("app.externalSessions.hint.connect", { app });
      case "restart":
        return t("app.externalSessions.hint.restart", { app });
      case "app":
        return t("app.externalSessions.hint.app", { app });
    }
  };
  const ready = () => props.draft.trim().length > 0 && !props.sending;
  const writable = () => canReply(props.session) || canCopy(props.session);
  const send = () => {
    if (ready() && writable()) props.onSend(canCopy(props.session));
  };
  return (
    <footer class="external-reply">
      <Show when={props.error}>
        {(error) => (
          <p class="external-reply-error" role="alert">
            {error()}
          </p>
        )}
      </Show>
      <Show when={writable()}>
        <div class="external-reply-box">
          <Textarea
            rows={1}
            value={props.draft}
            placeholder={t(
              canCopy(props.session) ? "app.externalSessions.reply.copy" : "app.externalSessions.reply.write",
            )}
            aria-label={t("app.externalSessions.reply.label")}
            aria-describedby={hintId}
            onInput={(event) => props.onDraftChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
              event.preventDefault();
              send();
            }}
          />
          <Show when={props.session.replying}>
            <IconButton variant="ghost" label={t("app.externalSessions.reply.stop")} onClick={() => props.onStop()}>
              <Square />
            </IconButton>
          </Show>
          <IconButton
            variant="default"
            label={t(
              canCopy(props.session) ? "app.externalSessions.reply.sendCopy" : "app.externalSessions.reply.send",
            )}
            disabled={!ready()}
            onClick={send}
          >
            <ArrowUp />
          </IconButton>
        </div>
      </Show>
      <div class="external-reply-hint" id={hintId}>
        <p>{hint()}</p>
        <Show when={props.session.reply === "connect"}>
          <Button type="button" variant="outline" size="xs" onClick={() => props.onClaudeReplies(true)}>
            {t("app.externalSessions.claude.turnOn")}
          </Button>
        </Show>
        <Show when={props.session.app === "claude" && props.list?.claudeReplies}>
          <Button type="button" variant="ghost" size="xs" onClick={() => props.onClaudeReplies(false)}>
            {t("app.externalSessions.claude.turnOff")}
          </Button>
        </Show>
      </div>
    </footer>
  );
}
