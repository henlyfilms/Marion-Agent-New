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

export interface WorkRunPlanUsage {
  usedPercent: number;
  resetsAt: number | null;
}

export interface WorkRunMetersProps {
  usage: ConversationWorkRunUsage | null | undefined;
  context: ConversationWorkRunContext | null | undefined;
  live: boolean;
  plan?: WorkRunPlanUsage | null | undefined;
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

const SMALL_PERCENT = 1;
const SMALL_COST = 0.01;

export function hasWorkRunPlan(plan: WorkRunPlanUsage | null | undefined): plan is WorkRunPlanUsage {
  return plan !== null && plan !== undefined && Number.isFinite(plan.usedPercent);
}

export function shouldShowWorkRunMeters(props: Pick<WorkRunMetersProps, "usage" | "context" | "plan">): boolean {
  const hasUsage = props.usage !== null && props.usage !== undefined;
  const hasContext = (props.context?.used ?? props.usage?.contextTokens ?? null) !== null;
  return hasUsage || hasWorkRunPlan(props.plan) || hasContext;
}

export function WorkRunMeters(props: WorkRunMetersProps) {
  const { t, format } = useText();
  const percentText = (value: number) =>
    value > 0 && value < SMALL_PERCENT
      ? t("chat.workRun.usage.below", { value: format.percent(SMALL_PERCENT / 100) })
      : format.percent(value / 100, { maximumFractionDigits: 0 });
  const costText = (value: number) =>
    value > 0 && value < SMALL_COST
      ? t("chat.workRun.usage.below", { value: format.currencyUsd(SMALL_COST) })
      : format.currencyUsd(value, { maximumFractionDigits: value < 10 ? 2 : 1 });
  const contextTokens = () => props.context?.used ?? props.usage?.contextTokens ?? null;
  const contextPercent = () => {
    const context = props.context;
    return context ? clampPercent((context.used / context.window) * 100) : null;
  };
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
  const planUsage = () => (hasWorkRunPlan(props.plan) ? props.plan : null);
  const planLabel = () => {
    const plan = planUsage();
    if (!plan) return null;
    const percent = format.percent(clampPercent(plan.usedPercent) / 100);
    return t("chat.workRun.sessionUsage", { percent });
  };
  const label = () =>
    [usageLabel() ?? planLabel(), contextLabel()].filter((part): part is string => part !== null).join(". ");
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
          <Show
            when={props.usage}
            fallback={
              <Show when={planUsage()}>
                {(plan) => (
                  <span class="work-run-meter" data-meter="usage">
                    <UsageWheel percent={clampPercent(plan().usedPercent)} size={props.size} live={props.live} />
                    <b class="work-run-meter-value">{percentText(clampPercent(plan().usedPercent))}</b>
                    <small class="work-run-meter-caption">{t("chat.workRun.meter.usage")}</small>
                  </span>
                )}
              </Show>
            }
          >
            {(usage) => (
              <span class="work-run-meter" data-meter="usage">
                <UsageWheel percent={usage().taskPercent} size={props.size} live={props.live} />
                <b class="work-run-meter-value">{usageValue()}</b>
                <small class="work-run-meter-caption">{t("chat.workRun.meter.usage")}</small>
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
        </LabelTooltipTrigger>
      </LabelTooltip>
    </Show>
  );

  function WorkRunMetersDetail(detail: WorkRunMetersProps) {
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
      if (!limit) return null;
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
    const resets = () => {
      const at = detail.usage?.limit?.resetsAt;
      return at
        ? t("chat.workRun.usage.resets", {
            time: format.date(at, { weekday: "short", hour: "numeric", minute: "2-digit" }),
          })
        : null;
    };
    const plan = () => {
      const usage = detail.plan;
      if (!usage || !Number.isFinite(usage.usedPercent)) return null;
      const percent = format.percent(clampPercent(usage.usedPercent) / 100);
      return usage.resetsAt === null
        ? t("chat.workRun.sessionUsage", { percent })
        : t("chat.workRun.sessionUsageResets", {
            percent,
            time: format.date(usage.resetsAt, { hour: "numeric", minute: "2-digit" }),
          });
    };
    return (
      <span class="work-run-meters-detail">
        <Show when={detail.usage}>
          {(usage) => (
            <>
              <strong>{t(detail.live ? "chat.workRun.usage.titleLive" : "chat.workRun.usage.title")}</strong>
              <span>{t("chat.workRun.usage.total", { tokens: format.number(workRunTokenTotal(usage().tokens)) })}</span>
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
        <Show when={!detail.usage && plan()}>
          <strong>{t(detail.live ? "chat.workRun.usage.titleLive" : "chat.workRun.usage.title")}</strong>
        </Show>
        <Show when={plan()}>{(line) => <small>{line()}</small>}</Show>
        <Show when={contextTokens() !== null}>
          <strong>{t("chat.workRun.context.title")}</strong>
          <Show
            when={detail.context}
            fallback={
              <span>{t("chat.workRun.context.unknownWindow", { used: format.number(contextTokens() ?? 0) })}</span>
            }
          >
            {(context) => (
              <span>
                {t("chat.workRun.context.detail", {
                  used: format.number(context().used),
                  window: format.number(context().window),
                  percent: percentText(contextPercent() ?? 0),
                })}
              </span>
            )}
          </Show>
        </Show>
      </span>
    );
  }
}
