import {
  type ConversationWorkRunContext,
  type ConversationWorkRunLimitKind,
  type ConversationWorkRunUsage,
  workRunTokenTotal,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { LabelTooltip, LabelTooltipTrigger } from "@marion/ui";
import { Show } from "solid-js";
import { useText } from "../../text";
import { clampPercent, UsageWheel } from "./UsageWheel";
import {
  type FiveHourMeterKind,
  resolveFiveHourSessionDetail,
  resolveFiveHourSessionMeter,
} from "./work-run-five-hour";

export interface WorkRunPlanUsage {
  usedPercent: number;
  resetsAt: number | null;
}

export interface WorkRunMetersProps {
  usage: ConversationWorkRunUsage | null | undefined;
  context: ConversationWorkRunContext | null | undefined;
  live: boolean;
  plan?: WorkRunPlanUsage | null | undefined;
  showFiveHourPercent?: boolean | undefined;
  costEstimated?: boolean | undefined;
  size?: "sm" | "md" | undefined;
}

const LIMIT_LABEL = {
  "five-hour": "chat.workRun.usage.limit.fiveHour",
  weekly: "chat.workRun.usage.limit.weekly",
  "weekly-opus": "chat.workRun.usage.limit.weeklyOpus",
  "weekly-sonnet": "chat.workRun.usage.limit.weeklySonnet",
  other: "chat.workRun.usage.limit.other",
} as const satisfies Record<ConversationWorkRunLimitKind, AppTextKey>;

const FIVE_HOUR_CAPTION = {
  "run-delta": "chat.workRun.meter.fiveHourRun",
  "account-now": "chat.workRun.meter.fiveHourAccount",
  "account-at-end": "chat.workRun.meter.fiveHourAccount",
} as const satisfies Record<FiveHourMeterKind, AppTextKey>;

const SMALL_PERCENT = 1;
const SMALL_COST = 0.01;

export function hasWorkRunPlan(plan: WorkRunPlanUsage | null | undefined): plan is WorkRunPlanUsage {
  return plan !== null && plan !== undefined && Number.isFinite(plan.usedPercent);
}

export function shouldShowWorkRunMeters(
  props: Pick<WorkRunMetersProps, "usage" | "context" | "plan" | "showFiveHourPercent" | "live">,
): boolean {
  const hasUsage = props.usage !== null && props.usage !== undefined;
  const hasContext = (props.context?.used ?? props.usage?.contextTokens ?? null) !== null;
  const hasFiveHour = Boolean(
    props.showFiveHourPercent && resolveFiveHourSessionMeter(props.usage, props.plan, props.live),
  );
  return hasUsage || hasContext || hasFiveHour;
}

function useMeterText() {
  const { t, format } = useText();
  const percentText = (value: number) =>
    value > 0 && value < SMALL_PERCENT
      ? t("chat.workRun.usage.below", { value: format.percent(SMALL_PERCENT / 100) })
      : format.percent(value / 100, { maximumFractionDigits: 0 });
  const costText = (value: number) =>
    value > 0 && value < SMALL_COST
      ? t("chat.workRun.usage.below", { value: format.currencyUsd(SMALL_COST) })
      : format.currencyUsd(value, { maximumFractionDigits: value < 10 ? 2 : 1 });
  return { t, format, percentText, costText };
}

function contextTokensOf(props: Pick<WorkRunMetersProps, "usage" | "context">): number | null {
  return props.context?.used ?? props.usage?.contextTokens ?? null;
}

function contextPercentOf(context: ConversationWorkRunContext | null | undefined): number | null {
  return context ? clampPercent((context.used / context.window) * 100) : null;
}

export function WorkRunMeters(props: WorkRunMetersProps) {
  const { t, format, percentText } = useMeterText();
  const contextTokens = () => contextTokensOf(props);
  const contextPercent = () => contextPercentOf(props.context);
  const total = () => (props.usage ? workRunTokenTotal(props.usage.tokens) : 0);
  const limitMoved = () => props.usage?.taskBasis === "limit" && props.usage.limit !== null;
  const usageValue = () => {
    const usage = props.usage;
    if (!usage) return "";
    return limitMoved()
      ? t("chat.workRun.meter.limitValue", { percent: percentText(usage.taskPercent) })
      : format.compact(total());
  };
  const contextValue = () => {
    const context = props.context;
    if (context)
      return t("chat.workRun.meter.contextValue", {
        used: format.compact(context.used),
        window: format.compact(context.window),
      });
    const tokens = contextTokens();
    return tokens === null ? "" : format.compact(tokens);
  };
  const usageLabel = () => {
    const usage = props.usage;
    if (!usage) return null;
    const limit = usage.limit;
    return limitMoved() && limit
      ? t("chat.workRun.meter.usageLimitLabel", {
          percent: percentText(usage.taskPercent),
          limit: t(LIMIT_LABEL[limit.kind]),
        })
      : usage.tokens.cached > 0
        ? t("chat.workRun.meter.usageCacheLabel", {
            tokens: format.number(total()),
            cached: format.number(usage.tokens.cached),
          })
        : t("chat.workRun.meter.usageLabel", { tokens: format.number(total()) });
  };
  const contextLabel = () => {
    const context = props.context;
    if (context)
      return t("chat.workRun.meter.contextLabel", {
        used: format.number(context.used),
        window: format.number(context.window),
      });
    const tokens = contextTokens();
    return tokens === null ? null : t("chat.workRun.meter.contextTokensLabel", { used: format.number(tokens) });
  };
  const fiveHour = () =>
    props.showFiveHourPercent ? resolveFiveHourSessionMeter(props.usage, props.plan, props.live) : null;
  const fiveHourValue = () => {
    const meter = fiveHour();
    if (!meter) return "";
    const text = percentText(meter.percent);
    return meter.kind === "run-delta" ? t("chat.workRun.meter.limitValue", { percent: text }) : text;
  };
  const fiveHourLabel = () => {
    const meter = fiveHour();
    if (!meter) return null;
    const percent = fiveHourValue();
    switch (meter.kind) {
      case "run-delta":
        return t("chat.workRun.meter.fiveHourRunLabel", { percent });
      case "account-now":
        return t("chat.workRun.meter.fiveHourAccountNowLabel", { percent });
      case "account-at-end":
        return t("chat.workRun.meter.fiveHourAccountEndLabel", { percent });
    }
  };
  const label = () =>
    [usageLabel(), contextLabel(), fiveHourLabel()].filter((part): part is string => part !== null).join(". ");
  const shown = () => shouldShowWorkRunMeters(props);
  return (
    <Show when={shown()}>
      <LabelTooltip content={<WorkRunMetersDetail {...props} />} class="work-run-meters-tip" placement="bottom-end">
        <LabelTooltipTrigger
          as="span"
          class="work-run-meters"
          data-size={props.size ?? "sm"}
          data-live={props.live ? "" : undefined}
          tabindex="0"
          aria-label={label()}
        >
          <Show when={props.usage}>
            {(usage) => (
              <span class="work-run-meter" data-meter="usage">
                <UsageWheel percent={usage().taskPercent} size={props.size} live={props.live} />
                <b class="work-run-meter-value">{usageValue()}</b>
                <small class="work-run-meter-caption">
                  {limitMoved() ? t("chat.workRun.meter.usageLimit") : t("chat.workRun.meter.usage")}
                </small>
              </span>
            )}
          </Show>
          <Show when={contextTokens() !== null}>
            <span class="work-run-meter" data-meter="context">
              <UsageWheel percent={contextPercent()} size={props.size} live={props.live} />
              <b class="work-run-meter-value">{contextValue()}</b>
              <small class="work-run-meter-caption">{t("chat.workRun.meter.context")}</small>
            </span>
          </Show>
          <Show when={fiveHour()}>
            {(meter) => (
              <span class="work-run-meter" data-meter="five-hour" data-scope={meter().kind}>
                <UsageWheel percent={clampPercent(meter().percent)} size={props.size} live={props.live} />
                <b class="work-run-meter-value">{fiveHourValue()}</b>
                <small class="work-run-meter-caption">{t(FIVE_HOUR_CAPTION[meter().kind])}</small>
              </span>
            )}
          </Show>
        </LabelTooltipTrigger>
      </LabelTooltip>
    </Show>
  );
}

export function WorkRunMetersDetail(detail: WorkRunMetersProps) {
  const { t, format, percentText, costText } = useMeterText();
  const contextTokens = () => contextTokensOf(detail);
  const contextPercent = () => contextPercentOf(detail.context);
  const tokenParts = () => {
    const tokens = detail.usage?.tokens;
    if (!tokens) return "";
    return [
      t("chat.workRun.usage.input", { count: format.number(tokens.input) }),
      tokens.cached > 0 ? t("chat.workRun.usage.cacheRead", { count: format.compact(tokens.cached) }) : null,
      tokens.cacheWrite > 0 ? t("chat.workRun.usage.cacheWrite", { count: format.compact(tokens.cacheWrite) }) : null,
      tokens.reasoning > 0
        ? t("chat.workRun.usage.outputReasoning", {
            count: format.compact(tokens.output),
            reasoning: format.compact(tokens.reasoning),
          })
        : t("chat.workRun.usage.output", { count: format.compact(tokens.output) }),
    ]
      .filter((part): part is string => part !== null)
      .join(" · ");
  };
  const limitLine = () => {
    const limit = detail.usage?.limit;
    if (!limit || (limit.kind === "five-hour" && fiveHourDetail())) return null;
    const name = t(LIMIT_LABEL[limit.kind]);
    const delta = limit.usedPercent - limit.startPercent;
    return delta > 0
      ? t("chat.workRun.usage.limitMoved", {
          limit: name,
          start: percentText(limit.startPercent),
          used: percentText(limit.usedPercent),
          delta: percentText(delta),
        })
      : t("chat.workRun.usage.limitUsed", { limit: name, used: percentText(limit.usedPercent) });
  };
  const resetTime = (at: number) => format.date(at, { weekday: "short", hour: "numeric", minute: "2-digit" });
  const resetText = (at: number) => t("chat.workRun.usage.resets", { time: resetTime(at) });
  const fiveHourLimitOfRun = () => detail.usage?.limit?.kind === "five-hour";
  const resets = () => {
    const limit = detail.usage?.limit;
    if (!limit?.resetsAt || (limit.kind === "five-hour" && fiveHourDetail())) return null;
    return resetText(limit.resetsAt);
  };
  const fiveHourDetail = () =>
    detail.showFiveHourPercent ? resolveFiveHourSessionDetail(detail.usage, detail.plan, detail.live) : null;
  const cumulativeLine = (tokens: ConversationWorkRunUsage["tokens"]) => {
    const total = workRunTokenTotal(tokens);
    return tokens.cached > 0
      ? t("chat.workRun.usage.cumulative", { total: format.compact(total), cached: format.compact(tokens.cached) })
      : t("chat.workRun.usage.total", { tokens: format.number(total) });
  };
  return (
    <span class="work-run-meters-detail">
      <Show when={contextTokens() !== null}>
        <strong>{t("chat.workRun.context.title")}</strong>
        <Show
          when={detail.context}
          fallback={
            <span>{t("chat.workRun.context.unknownWindow", { used: format.number(contextTokens() ?? 0) })}</span>
          }
        >
          {(context) => (
            <span class="work-run-meters-emphasis">
              {t("chat.workRun.context.detail", {
                used: format.compact(context().used),
                window: format.compact(context().window),
                percent: percentText(contextPercent() ?? 0),
              })}
            </span>
          )}
        </Show>
        <Show when={(detail.usage?.tokens.cached ?? 0) > 0}>
          <small>{t("chat.workRun.context.hint")}</small>
        </Show>
      </Show>
      <Show when={detail.usage}>
        {(usage) => (
          <>
            <strong>{t(detail.live ? "chat.workRun.usage.titleLive" : "chat.workRun.usage.title")}</strong>
            <span class="work-run-meters-emphasis">{cumulativeLine(usage().tokens)}</span>
            <small>{tokenParts()}</small>
            <Show when={usage().costUsd}>
              {(cost) => (
                <span>
                  {t(detail.costEstimated ? "chat.workRun.usage.costEstimated" : "chat.workRun.usage.cost", {
                    cost: costText(cost()),
                  })}
                </span>
              )}
            </Show>
            <Show when={limitLine()}>{(line) => <span>{line()}</span>}</Show>
            <Show when={resets()}>{(line) => <small>{line()}</small>}</Show>
            <Show when={usage().sessions > 1}>
              <small>{t("chat.workRun.usage.sessions", { count: usage().sessions })}</small>
            </Show>
            <small>
              {usage().taskBasis === "limit"
                ? t("chat.workRun.usage.ringLimit")
                : t("chat.workRun.usage.ringTokens", { percent: percentText(usage().taskPercent) })}
            </small>
          </>
        )}
      </Show>
      <Show when={fiveHourDetail()}>
        {(session) => (
          <>
            <strong>{t("chat.workRun.fiveHour.title")}</strong>
            <Show
              when={session().deltaPercent}
              fallback={
                <Show when={fiveHourLimitOfRun()}>
                  <span class="work-run-meters-emphasis">{t("chat.workRun.fiveHour.noChange")}</span>
                </Show>
              }
            >
              {(delta) => (
                <span class="work-run-meters-emphasis">
                  {t("chat.workRun.fiveHour.impact", {
                    delta: percentText(delta()),
                    start: percentText(session().startPercent ?? 0),
                    used: percentText(session().usedPercent),
                  })}
                </span>
              )}
            </Show>
            <span>
              {t(
                session().account === "account-now" ? "chat.workRun.fiveHour.current" : "chat.workRun.fiveHour.atEnd",
                {
                  used: percentText(session().usedPercent),
                },
              )}
            </span>
            <Show when={session().resetsAt}>
              {(at) => (
                <small>
                  {session().account === "account-now"
                    ? resetText(at())
                    : t("chat.workRun.fiveHour.resetAtEnd", { time: resetTime(at()) })}
                </small>
              )}
            </Show>
          </>
        )}
      </Show>
    </span>
  );
}
