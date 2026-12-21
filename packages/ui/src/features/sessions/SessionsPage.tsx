import { ProviderLogo, type ProviderLogoVariant } from "@marion/brand";
import {
  type AgentProviderId,
  agentProviderName,
  isLiveSession,
  type SessionList,
  type SessionRow,
  type SessionStatus,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Badge,
  Button,
  ChevronDown,
  Cloud,
  ExternalLink,
  IconButton,
  MessageSquare,
  RefreshCw,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SlidingTabs,
} from "@marion/ui";
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js";
import type { AgentProfile } from "../../data";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { formatChatTimestamp } from "../conversation/chat-timestamp";
import { createClock } from "../conversation/Subagents";
import { shortModelLabel } from "../conversation/short-model-label";
import { WorkRunMeters, type WorkRunPlanUsage } from "../usage/WorkRunMeters";
import { PageHeader, type PageHeaderFrame } from "../window/PageHeader";
import { ExternalSessions, type ExternalSessionsProps } from "./ExternalSessions";
import {
  ALL,
  runningSessionCounts,
  SESSION_KIND_FILTERS,
  SESSION_SORTS,
  SESSIONS_VIEWS,
  type SessionFilters,
  type SessionKindFilter,
  type SessionSort,
  type SessionsView,
  sessionAgents,
  sessionDurationMs,
  sessionProviders,
  sessionTokens,
  visibleSessions,
} from "./session-list-view";

export interface SessionsPageProps {
  phase: "loading" | "ready" | "error";
  list: SessionList | null;
  agents: readonly AgentProfile[];
  filters: SessionFilters;
  onFiltersChange: (filters: SessionFilters) => void;
  plan?: ((provider: AgentProviderId) => WorkRunPlanUsage | null) | undefined;
  onOpenChat: (row: SessionRow) => void;
  onOpenLink: (url: string) => void;
  onRetry: () => void;
  onBack?: (() => void) | undefined;
  frame?: PageHeaderFrame | undefined;
  hostName?: string | undefined;
  view: SessionsView;
  onViewChange: (view: SessionsView) => void;
  external: ExternalSessionsProps;
}

const VIEW_LABEL = {
  marion: "app.externalSessions.view.marion",
  desktop: "app.externalSessions.view.desktop",
} as const satisfies Record<SessionsView, AppTextKey>;

const KIND_LABEL = {
  all: "app.sessions.kind.all",
  reporter: "app.sessions.kind.reporter",
  builder: "app.sessions.kind.builder",
  cloud: "app.sessions.kind.cloud",
} as const satisfies Record<SessionKindFilter, AppTextKey>;

const KIND_ONE = {
  reporter: "app.sessions.kindOne.reporter",
  builder: "app.sessions.kindOne.builder",
  cloud: "app.sessions.kindOne.cloud",
} as const satisfies Record<SessionRow["kind"], AppTextKey>;

const SORT_LABEL = {
  recent: "app.sessions.sort.recent",
  longest: "app.sessions.sort.longest",
  usage: "app.sessions.sort.usage",
  context: "app.sessions.sort.context",
} as const satisfies Record<SessionSort, AppTextKey>;

const STATUS_LABEL = {
  running: "app.sessions.status.running",
  active: "app.sessions.status.active",
  completed: "app.sessions.status.completed",
  inactive: "app.sessions.status.inactive",
  failed: "app.sessions.status.failed",
  stopped: "app.sessions.status.stopped",
} as const satisfies Record<SessionStatus, AppTextKey>;

const STATUS_BADGE = {
  running: "primary-light",
  active: "secondary",
  completed: "secondary",
  inactive: "secondary",
  failed: "destructive-light",
  stopped: "secondary",
} as const satisfies Record<SessionStatus, string>;

const LOGO_PROVIDERS = [
  "codex",
  "claude",
  "grok",
  "opencode",
  "antigravity",
  "cline",
  "ollama",
] as const satisfies readonly ProviderLogoVariant[];

const BUILDER_LABEL: Partial<Record<AgentProviderId, AppTextKey>> = {
  claude: "chat.workRun.provider.claude",
  codex: "chat.workRun.provider.codex",
  antigravity: "chat.workRun.provider.antigravity",
  opencode: "chat.workRun.provider.opencode",
  ollama: "chat.workRun.provider.ollama",
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function logoOf(provider: AgentProviderId): ProviderLogoVariant | null {
  return LOGO_PROVIDERS.find((variant) => variant === provider) ?? null;
}

function useSessionTime() {
  const { t } = useText();
  const duration = (ms: number) => {
    const seconds = Math.max(0, Math.floor(ms / 1000));
    if (seconds < 60) return t("app.sessions.duration.seconds", { seconds });
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return t("app.sessions.duration.minutes", { minutes, seconds: seconds % 60 });
    return t("app.sessions.duration.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  };
  const ago = (iso: string, now: number) => {
    const elapsed = Math.max(0, now - Date.parse(iso));
    if (!Number.isFinite(elapsed) || elapsed < MINUTE) return t("app.sessions.ago.now");
    if (elapsed < HOUR) return t("app.sessions.ago.minutes", { count: Math.floor(elapsed / MINUTE) });
    if (elapsed < DAY) return t("app.sessions.ago.hours", { count: Math.floor(elapsed / HOUR) });
    return t("app.sessions.ago.days", { count: Math.floor(elapsed / DAY) });
  };
  return { duration, ago };
}

function ChoiceSelect<T extends string>(props: {
  label: string;
  options: readonly T[];
  value: T;
  text: (value: T) => string;
  onChange: (value: T) => void;
}) {
  return (
    <Select<T>
      options={[...props.options]}
      value={props.value}
      onChange={(next) => {
        if (next && next !== props.value) props.onChange(next);
      }}
      itemComponent={(item) => <SelectItem item={item.item}>{props.text(item.item.rawValue)}</SelectItem>}
    >
      <SelectTrigger size="sm" class="sessions-select" aria-label={props.label}>
        <SelectValue<T>>{() => props.text(props.value)}</SelectValue>
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
}

export function SessionsPage(props: SessionsPageProps) {
  const { t } = useText();
  const rows = () => props.list?.sessions ?? [];
  const anyRunning = () => rows().some((row) => row.status === "running");
  const now = createClock(anyRunning);
  const runningCounts = createMemo(() => runningSessionCounts(rows()));
  const shown = createMemo(() => visibleSessions(rows(), props.filters, now()));
  const [openId, setOpenId] = createSignal<string | null>(null);
  const agentName = (agentId: string) =>
    props.agents.find((agent) => agent.id === agentId)?.name ?? t("app.sessions.unknownAgent");
  const providers = createMemo(() => [ALL, ...sessionProviders(rows())] as const);
  const agentIds = createMemo(() => [ALL, ...sessionAgents(rows())]);
  const filtered = () => props.filters.kind !== ALL || props.filters.provider !== ALL || props.filters.agentId !== ALL;
  const change = (patch: Partial<SessionFilters>) => props.onFiltersChange({ ...props.filters, ...patch });
  return (
    <section class="sessions-page" aria-label={t("app.sessions.title")}>
      <PageHeader title={t("app.sessions.title")} hostName={props.hostName} onBack={props.onBack} frame={props.frame}>
        <Show when={props.view === "marion" && runningCounts().all > 0}>
          <span class="sessions-live-chip">
            <span class="sessions-live-dot" aria-hidden="true" />
            {t("app.sessions.liveCount", { count: runningCounts().all })}
          </span>
        </Show>
        <SlidingTabs.Root
          value={props.view}
          onChange={(value: string) => {
            const view = SESSIONS_VIEWS.find((candidate) => candidate === value);
            if (view) props.onViewChange(view);
          }}
        >
          <SlidingTabs.List class="sessions-views" aria-label={t("app.externalSessions.view")}>
            <For each={SESSIONS_VIEWS}>
              {(view) => <SlidingTabs.Trigger value={view}>{t(VIEW_LABEL[view])}</SlidingTabs.Trigger>}
            </For>
          </SlidingTabs.List>
        </SlidingTabs.Root>
      </PageHeader>
      <Show when={props.view === "marion"} fallback={<ExternalSessions {...props.external} />}>
        <div class="sessions-toolbar">
          <SlidingTabs.Root
            value={props.filters.kind}
            onChange={(value: string) => {
              const kind = SESSION_KIND_FILTERS.find((candidate) => candidate === value);
              if (kind) change({ kind });
            }}
          >
            <SlidingTabs.List class="sessions-kinds" aria-label={t("app.sessions.kinds")}>
              <For each={SESSION_KIND_FILTERS}>
                {(kind) => (
                  <SlidingTabs.Trigger value={kind}>
                    {t(KIND_LABEL[kind])}
                    <Show when={runningCounts()[kind] > 0}>
                      <small class="sessions-kind-count">{runningCounts()[kind]}</small>
                    </Show>
                  </SlidingTabs.Trigger>
                )}
              </For>
            </SlidingTabs.List>
          </SlidingTabs.Root>
          <div class="sessions-selects">
            <ChoiceSelect
              label={t("app.sessions.provider")}
              options={providers()}
              value={props.filters.provider}
              text={(provider) => (provider === ALL ? t("app.sessions.provider.all") : agentProviderName(provider))}
              onChange={(provider) => change({ provider })}
            />
            <ChoiceSelect
              label={t("app.sessions.agent")}
              options={agentIds()}
              value={props.filters.agentId}
              text={(agentId) => (agentId === ALL ? t("app.sessions.agent.all") : agentName(agentId))}
              onChange={(agentId) => change({ agentId })}
            />
            <ChoiceSelect
              label={t("app.sessions.sort")}
              options={SESSION_SORTS}
              value={props.filters.sort}
              text={(sort) => t(SORT_LABEL[sort])}
              onChange={(sort) => change({ sort })}
            />
          </div>
        </div>
        <div class="sessions-scroll">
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
            <Match when={shown().length === 0}>
              <div class="sessions-empty">
                <p class="sessions-empty-title">
                  {t(filtered() ? "app.sessions.empty.filtered" : "app.sessions.empty.title")}
                </p>
                <p class="sessions-empty-detail">{t("app.sessions.empty.detail")}</p>
                <Show when={filtered()}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => change({ kind: ALL, provider: ALL, agentId: ALL })}
                  >
                    {t("app.sessions.empty.clear")}
                  </Button>
                </Show>
              </div>
            </Match>
            <Match when={shown().length > 0}>
              <ul class="sessions-list" aria-label={t("app.sessions.list")}>
                <For each={shown()} keyed={(row) => row.id}>
                  {(row) => (
                    <SessionRowItem
                      row={row()}
                      now={now()}
                      open={openId() === row().id}
                      onToggle={() => setOpenId((current) => (current === row().id ? null : row().id))}
                      agent={props.agents.find((agent) => agent.id === row().agentId)}
                      agentName={agentName(row().agentId)}
                      plan={props.plan?.(row().provider) ?? null}
                      onOpenChat={props.onOpenChat}
                      onOpenLink={props.onOpenLink}
                    />
                  )}
                </For>
              </ul>
              <Show when={props.list?.truncated}>
                <p class="sessions-note">{t("app.sessions.truncated")}</p>
              </Show>
            </Match>
          </Switch>
        </div>
      </Show>
    </section>
  );
}

function SessionRowItem(props: {
  row: SessionRow;
  now: number;
  open: boolean;
  onToggle: () => void;
  agent: AgentProfile | undefined;
  agentName: string;
  plan: WorkRunPlanUsage | null;
  onOpenChat: (row: SessionRow) => void;
  onOpenLink: (url: string) => void;
}) {
  const { t, format } = useText();
  const time = useSessionTime();
  const detailsId = createUniqueId();
  const live = () => isLiveSession(props.row.status);
  const running = () => props.row.status === "running";
  const title = () =>
    props.row.title ??
    (props.row.kind === "reporter" && props.row.taskId === null
      ? t("app.sessions.mainChatStarted", { time: formatChatTimestamp(new Date(props.row.startedAt), format, t) })
      : "");
  const model = () => (props.row.model ? shortModelLabel(props.row.provider, props.row.model) : null);
  const meta = () =>
    [
      props.agentName,
      props.row.kind === "cloud"
        ? t("chat.workRun.provider.cloud")
        : props.row.kind === "builder"
          ? builderName(props.row.provider)
          : agentProviderName(props.row.provider),
      model(),
    ]
      .filter((part): part is string => part !== null && part.length > 0)
      .join(" · ");
  const builderName = (provider: AgentProviderId) => {
    const key = BUILDER_LABEL[provider];
    return key ? t(key) : agentProviderName(provider);
  };
  const statusText = () =>
    props.row.kind === "cloud" && props.row.status === "completed"
      ? t("app.sessions.status.started")
      : t(STATUS_LABEL[props.row.status]);
  const duration = () => time.duration(sessionDurationMs(props.row, props.now));
  const timing = () =>
    live()
      ? duration()
      : t("app.sessions.timing", { duration: duration(), ago: time.ago(props.row.startedAt, props.now) });
  const logo = () => logoOf(props.row.provider);
  const startedAt = () => format.date(Date.parse(props.row.startedAt), { dateStyle: "medium", timeStyle: "short" });
  const endedAt = () =>
    props.row.endedAt ? format.date(Date.parse(props.row.endedAt), { dateStyle: "medium", timeStyle: "short" }) : null;
  return (
    <li class="session-row" data-open={props.open ? "" : undefined} data-status={props.row.status}>
      <div class="session-row-line">
        <Button
          type="button"
          variant="ghost"
          class="session-row-main"
          aria-expanded={props.open ? "true" : "false"}
          aria-controls={detailsId}
          aria-label={t("app.sessions.row.expand", { title: title() || meta() })}
          onClick={() => props.onToggle()}
        >
          <span class="session-row-icons" data-kind={props.row.kind}>
            <Show when={props.agent}>{(agent) => <AgentAvatar agent={agent()} class="session-row-avatar" />}</Show>
            <Show when={logo()}>
              {(variant) => (
                <span class="session-row-logo" data-kind={props.row.kind} data-provider={variant()}>
                  <ProviderLogo provider={variant()} class="session-row-provider" />
                  <Show when={props.row.kind === "cloud"}>
                    <Cloud class="session-row-cloud" aria-hidden="true" />
                  </Show>
                </span>
              )}
            </Show>
            <Show when={running()}>
              <span class="session-row-live" aria-hidden="true" />
            </Show>
          </span>
          <span class="session-row-text">
            <span class="session-row-title">
              <Show when={props.row.kind !== "reporter"}>
                <span class="session-row-tag" data-kind={props.row.kind}>
                  {t(KIND_ONE[props.row.kind])}
                </span>
              </Show>
              <span class="session-row-title-text">{title() || meta()}</span>
            </span>
            <span class="session-row-meta">{meta()}</span>
          </span>
          <span class="session-row-side">
            <Badge variant={STATUS_BADGE[props.row.status]} class="session-row-status">
              {statusText()}
            </Badge>
            <span class="session-row-time">{timing()}</span>
          </span>
          <ChevronDown class="session-row-chevron" aria-hidden="true" />
        </Button>
        <span class="session-row-meters">
          <WorkRunMeters
            usage={props.row.usage}
            context={props.row.context}
            live={running()}
            plan={props.row.kind === "builder" ? props.plan : null}
            costEstimated={props.row.costEstimated}
          />
        </span>
        <span class="session-row-quick">
          <Show when={props.row.url}>
            {(url) => (
              <IconButton variant="ghost" label={t("app.sessions.open.cloud")} onClick={() => props.onOpenLink(url())}>
                <ExternalLink />
              </IconButton>
            )}
          </Show>
          <IconButton
            variant="ghost"
            label={t(props.row.messageId ? "app.sessions.open.card" : "app.sessions.open.chat")}
            onClick={() => props.onOpenChat(props.row)}
          >
            <MessageSquare />
          </IconButton>
        </span>
      </div>
      <div class="session-row-details" id={detailsId} inert={props.open ? undefined : true}>
        <div class="session-row-details-inner">
          <dl class="session-facts">
            <div>
              <dt>{t("app.sessions.fact.agent")}</dt>
              <dd>{props.agentName}</dd>
            </div>
            <div>
              <dt>{t("app.sessions.fact.kind")}</dt>
              <dd>{t(KIND_ONE[props.row.kind])}</dd>
            </div>
            <Show when={model()}>
              {(name) => (
                <div>
                  <dt>{t("app.sessions.fact.model")}</dt>
                  <dd>
                    {props.row.effort
                      ? t("app.sessions.fact.modelEffort", { model: name(), effort: props.row.effort })
                      : name()}
                  </dd>
                </div>
              )}
            </Show>
            <Show when={props.row.folder}>
              {(folder) => (
                <div class="session-fact-wide">
                  <dt>{t("app.sessions.fact.folder")}</dt>
                  <dd title={folder()}>{folder()}</dd>
                </div>
              )}
            </Show>
            <div>
              <dt>{t("app.sessions.fact.started")}</dt>
              <dd>{startedAt()}</dd>
            </div>
            <Show when={endedAt()}>
              {(ended) => (
                <div>
                  <dt>{t(props.row.status === "stopped" ? "app.sessions.fact.stopped" : "app.sessions.fact.ended")}</dt>
                  <dd>{ended()}</dd>
                </div>
              )}
            </Show>
            <div>
              <dt>{t("app.sessions.fact.duration")}</dt>
              <dd>{duration()}</dd>
            </div>
            <Show when={sessionTokens(props.row) > 0}>
              <div>
                <dt>{t("app.sessions.fact.tokens")}</dt>
                <dd>{format.number(sessionTokens(props.row))}</dd>
              </div>
            </Show>
          </dl>
          <div class="session-actions">
            <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenChat(props.row)}>
              <MessageSquare data-icon="inline-start" aria-hidden="true" />
              {t(props.row.messageId ? "app.sessions.open.card" : "app.sessions.open.chat")}
            </Button>
            <Show when={props.row.url}>
              {(url) => (
                <Button type="button" variant="outline" size="sm" onClick={() => props.onOpenLink(url())}>
                  {t("app.sessions.open.cloud")}
                  <ExternalLink data-icon="inline-end" aria-hidden="true" />
                </Button>
              )}
            </Show>
          </div>
        </div>
      </div>
    </li>
  );
}
