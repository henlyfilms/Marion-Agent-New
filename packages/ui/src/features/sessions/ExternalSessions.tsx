import { ProviderLogo } from "@marion/brand";
import {
  EXTERNAL_MESSAGE_LIMIT,
  EXTERNAL_SESSION_APPS,
  type ExternalSession,
  type ExternalSessionApp,
  type ExternalSessionListContent,
  type ExternalSessionMessage,
  type ExternalSessionTranscript,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  ArrowLeft,
  ArrowUp,
  Button,
  ChevronRight,
  ExternalLink,
  IconButton,
  Input,
  LoaderCircle,
  RefreshCw,
  Search,
  SlidingTabs,
  SquareTerminal,
  Textarea,
  X,
} from "@marion/ui";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  flush,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { useText } from "../../text";
import { createClock } from "../conversation/Subagents";
import { shortModelLabel } from "../conversation/short-model-label";
import { ExternalTranscript } from "./ExternalTranscript";
import {
  type ExternalSessionFilters,
  type ExternalSessionRow,
  externalSessionFolder,
  externalSessionIsLive,
  shownExternalSessions,
} from "./external-session-view";
import { ALL } from "./session-list-view";

export interface ExternalSessionConversation extends Omit<ExternalSessionTranscript, "content"> {
  messages: readonly ExternalSessionMessage[];
  earlier: boolean;
  newFrom: string | null;
}

export interface ExternalSessionsProps {
  phase: "loading" | "ready" | "error";
  list: ExternalSessionListContent | null;
  filters: ExternalSessionFilters;
  selectedId: string | null;
  transcript: ExternalSessionConversation | null;
  transcriptFailed: boolean;
  draft: string;
  sending: boolean;
  sendError: string | null;
  onFiltersChange: (filters: ExternalSessionFilters) => void;
  onSelect: (id: string | null) => void;
  onDraftChange: (text: string) => void;
  onSend: () => void;
  onOpenContinued: () => void;
  onEarlier: () => void;
  onOpenApp: () => void;
  onOpenLink: (url: string) => void;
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
const FIRST_MESSAGES = 40;
const ROWS_PER_PAGE = 100;
const REST_AFTER_MS = 520;
const CLOSE_FALLBACK_MS = 600;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function ExternalSessions(props: ExternalSessionsProps) {
  const { t } = useText();
  const now = createClock(() => true);
  const shown = createMemo(() => shownExternalSessions(props.list?.sessions ?? [], props.filters));
  const apps = () => EXTERNAL_SESSION_APPS.filter((app) => props.list?.apps.includes(app));
  const change = (patch: Partial<ExternalSessionFilters>) => props.onFiltersChange({ ...props.filters, ...patch });
  const selected = createMemo(
    () =>
      props.list?.sessions.find(({ id }) => id === props.selectedId) ??
      (props.transcript?.session.id === props.selectedId ? props.transcript?.session : undefined),
  );
  const open = () => selected() !== undefined;
  const [closed, setClosed] = createSignal(true);
  const pane = createMemo<ExternalSession | undefined>((last) => selected() ?? (closed() ? undefined : last));
  createEffect(open, (isOpen) => {
    if (isOpen) {
      setClosed(false);
      return;
    }
    const timer = window.setTimeout(() => setClosed(true), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  });
  let root: HTMLDivElement | undefined;
  const close = () => {
    const id = props.selectedId;
    props.onSelect(null);
    flush();
    if (id) root?.querySelector<HTMLElement>(`[data-session="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  };
  onSettled(() => {
    const closeWithEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !untrack(open)) return;
      event.preventDefault();
      close();
    };
    root?.addEventListener("keydown", closeWithEscape);
    return () => root?.removeEventListener("keydown", closeWithEscape);
  });
  const [archivedOpen, setArchivedOpen] = createSignal(false);
  const searching = () => props.filters.query.trim().length > 0;
  const showArchived = () => archivedOpen() || searching();
  const rows = (label: AppTextKey, sessions: () => readonly ExternalSessionRow[]) => (
    <SessionRows
      label={t(label)}
      rows={sessions()}
      now={now()}
      selectedId={props.selectedId}
      searching={searching()}
      onSelect={(id) => (id === props.selectedId ? close() : props.onSelect(id))}
    />
  );
  const group = (label: AppTextKey, sessions: () => readonly ExternalSessionRow[]) => (
    <Show when={sessions().length > 0}>
      <h3 class="external-sessions-group">{t(label)}</h3>
      {rows(label, sessions)}
    </Show>
  );
  return (
    <div ref={root} class="external-sessions" data-open={open() ? "" : undefined}>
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
          <label class="search-field external-sessions-field">
            <Search aria-hidden="true" />
            <Input
              type="search"
              value={props.filters.query}
              placeholder={t("app.externalSessions.search")}
              aria-label={t("app.externalSessions.search")}
              onInput={(event) => change({ query: event.currentTarget.value })}
            />
          </label>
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
      <div class="external-sessions-body">
        <div class="external-sessions-list">
          <Switch>
            <Match when={props.phase === "loading" && !props.list}>
              <div class="sessions-skeleton" aria-hidden="true">
                <For each={[0, 1, 2, 3, 4, 5, 6, 7]}>{() => <span />}</For>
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
            <Match when={shown().live.length + shown().recent.length + shown().archived.length === 0}>
              <div class="sessions-empty">
                <p class="sessions-empty-title">
                  {t(apps().length === 0 ? "app.externalSessions.empty.noApps" : "app.sessions.empty.filtered")}
                </p>
                <p class="sessions-empty-detail">{t("app.externalSessions.empty.detail")}</p>
              </div>
            </Match>
            <Match when={true}>
              <div class="external-sessions-groups">
                {group("app.externalSessions.group.live", () => shown().live)}
                {group("app.externalSessions.group.recent", () => shown().recent)}
                <Show when={shown().archived.length > 0}>
                  <h3 class="external-sessions-group">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      class="external-sessions-toggle"
                      aria-expanded={showArchived() ? "true" : "false"}
                      onClick={() => setArchivedOpen(!archivedOpen())}
                    >
                      <ChevronRight data-icon="inline-start" aria-hidden="true" />
                      {t("app.externalSessions.group.archived")}
                      <span class="external-sessions-count">{shown().archived.length}</span>
                    </Button>
                  </h3>
                  <Show when={showArchived()}>
                    {rows("app.externalSessions.group.archived", () => shown().archived)}
                  </Show>
                </Show>
              </div>
            </Match>
          </Switch>
          <Show when={props.list}>
            <p class="external-sessions-note">{t("app.externalSessions.cloudNote")}</p>
          </Show>
        </div>
        <div
          class="external-session-pane"
          inert={open() ? undefined : true}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && !open()) setClosed(true);
          }}
        >
          <Show when={pane()}>{(session) => <SessionView {...props} session={session()} onClose={close} />}</Show>
        </div>
      </div>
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

function SessionRows(props: {
  label: string;
  rows: readonly ExternalSessionRow[];
  now: number;
  selectedId: string | null;
  searching: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useText();
  const [limit, setLimit] = createSignal(ROWS_PER_PAGE);
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const isExpanded = (id: string) => props.searching || expanded().has(id);
  const toggle = (id: string) => {
    const next = new Set(expanded());
    if (!next.delete(id)) next.add(id);
    setExpanded(next);
  };
  return (
    <>
      <ul class="external-sessions-rows" aria-label={props.label}>
        <For each={props.rows.slice(0, limit())} keyed={(row) => row.session.id}>
          {(row) => (
            <li>
              <SessionItem
                session={row().session}
                now={props.now}
                selected={row().session.id === props.selectedId}
                onSelect={() => props.onSelect(row().session.id)}
              />
              <Show when={row().helpers.length > 0}>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  class="external-sessions-toggle external-sessions-helpers-toggle"
                  aria-expanded={isExpanded(row().session.id) ? "true" : "false"}
                  onClick={() => toggle(row().session.id)}
                >
                  <ChevronRight data-icon="inline-start" aria-hidden="true" />
                  {t("app.externalSessions.helpers", { count: row().helpers.length })}
                </Button>
                <Show when={isExpanded(row().session.id)}>
                  <ul class="external-sessions-helpers">
                    <For each={row().helpers} keyed={(helper) => helper.id}>
                      {(helper) => (
                        <li>
                          <SessionItem
                            session={helper()}
                            now={props.now}
                            selected={helper().id === props.selectedId}
                            onSelect={() => props.onSelect(helper().id)}
                          />
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </Show>
            </li>
          )}
        </For>
      </ul>
      <Show when={props.rows.length > limit()}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class="external-sessions-more"
          onClick={() => setLimit(limit() + ROWS_PER_PAGE)}
        >
          {t("app.externalSessions.more")}
        </Button>
      </Show>
    </>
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
  const model = () => props.session.model && shortModelLabel(props.session.app, props.session.model);
  return (
    <Button
      type="button"
      variant="ghost"
      class="external-session-item"
      data-session={props.session.id}
      aria-current={props.selected ? "true" : undefined}
      onClick={() => props.onSelect()}
    >
      <AppLogo session={props.session} />
      <span class="session-row-text">
        <span class="session-row-title-text external-session-title">
          {props.session.title ?? t("app.externalSessions.untitled")}
        </span>
        <span class="session-row-meta external-session-place">
          <Show when={externalSessionIsLive(props.session)}>
            <span data-status={props.session.status}>{t(STATUS_TEXT[props.session.status])}</span>
          </Show>
          <Show when={externalSessionFolder(props.session)}>{(folder) => <span>{folder()}</span>}</Show>
        </span>
      </span>
      <span class="session-row-meta external-session-model">{model()}</span>
      <span class="session-row-meta external-session-ago">{ago()}</span>
    </Button>
  );
}

function SessionView(props: ExternalSessionsProps & { session: ExternalSession; onClose: () => void }) {
  const { t } = useText();
  const [scroller, setScroller] = createSignal<HTMLDivElement>();
  let atEnd = true;
  let shownId: string | null = null;
  let earlierFrom: number | null = null;
  const transcript = () => (props.transcript?.session.id === props.session.id ? props.transcript : null);
  const [wholeId, setWholeId] = createSignal<string | null>(null);
  const messages = () => {
    const all = transcript()?.messages ?? [];
    return wholeId() === props.session.id ? all : all.slice(-FIRST_MESSAGES);
  };
  const hasMessages = () => transcript() !== null;
  createEffect(
    () => (hasMessages() ? props.session.id : null),
    (id) => {
      if (id === null) return;
      const timer = window.setTimeout(() => setWholeId(id), REST_AFTER_MS);
      return () => window.clearTimeout(timer);
    },
  );
  createEffect(
    () => [scroller(), transcript() && messages(), transcript()?.session.id, props.session.status] as const,
    ([element, shown, id]) => {
      if (!element || !shown || !id) return;
      if (shownId !== id) {
        atEnd = true;
        earlierFrom = null;
      }
      shownId = id;
      if (earlierFrom !== null) {
        element.scrollTop += element.scrollHeight - earlierFrom;
        earlierFrom = null;
      } else if (atEnd) element.scrollTop = element.scrollHeight;
    },
  );
  createEffect(scroller, (element) => {
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (atEnd) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  });
  const model = () => props.session.model && shortModelLabel(props.session.app, props.session.model);
  const facts = () => [t(APP_NAME[props.session.app]), model(), props.session.folder].filter(Boolean).join(" · ");
  const app = () => t(APP_NAME[props.session.app]);
  return (
    <section class="external-session" aria-label={props.session.title ?? t("app.externalSessions.untitled")}>
      <header class="external-session-header">
        <IconButton
          class="external-session-back"
          variant="ghost"
          label={t("app.externalSessions.back")}
          onClick={() => props.onClose()}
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          class="external-session-open"
          onClick={() => props.onOpenApp()}
        >
          {t("app.externalSessions.openApp", { app: app() })}
          <ExternalLink data-icon="inline-end" aria-hidden="true" />
        </Button>
        <IconButton
          class="external-session-close"
          variant="ghost"
          label={t("app.externalSessions.close")}
          onClick={() => props.onClose()}
        >
          <X />
        </IconButton>
      </header>
      <div
        class="external-session-messages"
        ref={setScroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END;
        }}
      >
        <Switch>
          <Match when={transcript()}>
            {(current) => (
              <For each={[current().session.id]}>
                {() => (
                  <div class="external-session-column">
                    <Show when={current().earlier && current().messages.length >= EXTERNAL_MESSAGE_LIMIT}>
                      <p class="external-session-notice">{t("app.externalSessions.earliest", { app: app() })}</p>
                    </Show>
                    <Show when={current().earlier && current().messages.length < EXTERNAL_MESSAGE_LIMIT}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        class="external-session-earlier"
                        onClick={() => {
                          earlierFrom = scroller()?.scrollHeight ?? null;
                          props.onEarlier();
                        }}
                      >
                        {t("app.externalSessions.earlier")}
                      </Button>
                    </Show>
                    <ExternalTranscript
                      messages={messages()}
                      newFrom={current().newFrom}
                      working={props.session.status === "working"}
                      workingSince={current().workingSince}
                      onOpenLink={props.onOpenLink}
                    />
                    <Show when={current().messages.length === 0}>
                      <p class="external-session-notice">{t("app.externalSessions.noMessages")}</p>
                    </Show>
                  </div>
                )}
              </For>
            )}
          </Match>
          <Match when={props.transcriptFailed}>
            <p class="external-session-notice" role="alert">
              {t("app.externalSessions.readFailed")}
            </p>
          </Match>
          <Match when={true}>
            <div class="external-session-column external-session-loading" aria-hidden="true">
              <For each={["user", "long", "long", "short", "long", "short"]}>{(size) => <span data-size={size} />}</For>
            </div>
          </Match>
        </Switch>
      </div>
      <Show
        when={props.session.parentId}
        fallback={<SessionReply {...props} canReply={(transcript()?.messages.length ?? 0) > 0} />}
      >
        {(parentId) => (
          <footer class="external-reply">
            <div class="external-reply-column">
              <div class="external-reply-continued">
                <p>{t("app.externalSessions.helperReply")}</p>
                <Button type="button" variant="outline" size="xs" onClick={() => props.onSelect(parentId())}>
                  {t("app.externalSessions.helperReply.open")}
                </Button>
              </div>
            </div>
          </footer>
        )}
      </Show>
    </section>
  );
}

function SessionReply(props: ExternalSessionsProps & { session: ExternalSession; canReply: boolean }) {
  const { t } = useText();
  const hintId = createUniqueId();
  const ready = () => props.draft.trim().length > 0 && !props.sending && props.canReply;
  const send = () => {
    if (ready()) props.onSend();
  };
  return (
    <footer class="external-reply">
      <div class="external-reply-column">
        <Show when={props.sendError}>
          {(error) => (
            <p class="external-reply-error" role="alert">
              {error()}
            </p>
          )}
        </Show>
        <Show when={props.session.continued}>
          <div class="external-reply-continued">
            <p>{t("app.externalSessions.continued")}</p>
            <Button type="button" variant="outline" size="xs" onClick={() => props.onOpenContinued()}>
              {t("app.externalSessions.continued.open")}
            </Button>
          </div>
        </Show>
        <div class="external-reply-box">
          <Textarea
            rows={1}
            value={props.draft}
            readonly={props.sending}
            placeholder={t("app.externalSessions.reply.write")}
            aria-label={t("app.externalSessions.reply.label")}
            aria-describedby={hintId}
            onInput={(event) => props.onDraftChange(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
              event.preventDefault();
              send();
            }}
          />
          <IconButton
            variant="default"
            label={t("app.externalSessions.reply.send")}
            disabled={!ready()}
            aria-busy={props.sending ? "true" : undefined}
            onClick={send}
          >
            <Show when={props.sending} fallback={<ArrowUp />}>
              <LoaderCircle class="external-reply-spinner" />
            </Show>
          </IconButton>
        </div>
        <p class="external-reply-hint" id={hintId} role="status">
          {t(props.sending ? "app.externalSessions.reply.sending" : "app.externalSessions.hint")}
        </p>
      </div>
    </footer>
  );
}
