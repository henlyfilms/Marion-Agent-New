import { ProviderLogo, type ProviderLogoVariant } from "@marion/brand";
import type {
  ConversationWorkRun,
  ConversationWorkRunProvider,
  ConversationWorkRunStatus,
  ConversationWorkRunStep,
  ConversationWorkRunStepKind,
} from "@marion/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@marion/i18n";
import {
  Badge,
  Button,
  CircleCheck,
  Cloud,
  ExternalLink,
  FolderOpen,
  LabelTooltip,
  LabelTooltipTrigger,
  RadialProgress,
  type RadialProgressTone,
  Square,
  TriangleAlert,
} from "@marion/ui";
import { For, Match, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { createClock, timeOf, useDuration } from "./Subagents";
import { shortModelLabel } from "./short-model-label";

export interface WorkRunSessionUsage {
  usedPercent: number;
  resetsAt: number | null;
}

export interface WorkRunCardProps {
  run: ConversationWorkRun;
  session?: WorkRunSessionUsage | null | undefined;
  onOpenLink?: ((url: string) => void) | undefined;
}

type WorkRunProviderName = ConversationWorkRunProvider | "cloud";

const PROVIDER_LABEL = {
  claude: "chat.workRun.provider.claude",
  codex: "chat.workRun.provider.codex",
  gemini: "chat.workRun.provider.gemini",
  cloud: "chat.workRun.provider.cloud",
} as const satisfies Record<WorkRunProviderName, AppTextKey>;

const PROVIDER_LOGO = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
} as const satisfies Record<ConversationWorkRunProvider, ProviderLogoVariant>;

const STATUS_BADGE = {
  running: "primary-light",
  completed: "success-light",
  failed: "destructive-light",
  stopped: "secondary",
} as const satisfies Record<ConversationWorkRunStatus, string>;

function statusText(t: AppTranslate, run: ConversationWorkRun, time: string): string {
  switch (run.status) {
    case "running":
      return t("chat.workRun.status.running", { time });
    case "completed":
      return run.kind === "cloud"
        ? t("chat.workRun.status.started", { time })
        : t("chat.workRun.status.completed", { time });
    case "failed":
      return t("chat.workRun.status.failed", { time });
    case "stopped":
      return t("chat.workRun.status.stopped", { time });
  }
}

function stepText(t: AppTranslate, step: ConversationWorkRunStep): string {
  switch (step.kind) {
    case "start":
      return t("chat.workRun.step.start", { detail: step.detail });
    case "launch-repo":
      return t("chat.workRun.step.launchRepo", { detail: step.detail });
    case "launch-folder":
      return t("chat.workRun.step.launchFolder", { detail: step.detail });
    case "link":
      return t("chat.workRun.step.link");
    case "finish":
      return t("chat.workRun.step.finish");
    case "stop":
      return t("chat.workRun.step.stop");
    case "error":
      return step.detail;
  }
}

const RING_WARNING_PERCENT = 70;
const RING_DANGER_PERCENT = 90;

function ringTone(percent: number): RadialProgressTone {
  if (percent >= RING_DANGER_PERCENT) return "danger";
  return percent >= RING_WARNING_PERCENT ? "warning" : "accent";
}

function StepIcon(props: { kind: ConversationWorkRunStepKind }) {
  return (
    <Switch fallback={<FolderOpen class="work-run-step-icon" aria-hidden="true" />}>
      <Match when={props.kind === "launch-repo" || props.kind === "launch-folder" || props.kind === "link"}>
        <Cloud class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "finish"}>
        <CircleCheck class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "stop"}>
        <Square class="work-run-step-icon" aria-hidden="true" />
      </Match>
      <Match when={props.kind === "error"}>
        <TriangleAlert class="work-run-step-icon" aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function UsageRing(props: { label: string; percent: number; detail: string }) {
  const { format } = useText();
  return (
    <LabelTooltip content={props.detail}>
      <LabelTooltipTrigger as="span" class="work-run-ring" tabindex="0" aria-label={props.detail}>
        <RadialProgress class="work-run-ring-chart" value={props.percent} tone={ringTone(props.percent)} />
        <span class="work-run-ring-label">{props.label}</span>
        <span class="work-run-ring-value">{format.percent(props.percent / 100)}</span>
      </LabelTooltipTrigger>
    </LabelTooltip>
  );
}

export function WorkRunCard(props: WorkRunCardProps) {
  const { t, format } = useText();
  const duration = useDuration();
  const now = createClock(() => props.run.status === "running");
  const elapsed = () => duration(timeOf(props.run.endedAt, now()) - timeOf(props.run.startedAt, now()));
  const cloud = () => props.run.kind === "cloud";
  const providerName = () => t(PROVIDER_LABEL[cloud() ? "cloud" : props.run.provider]);
  const subtitle = () =>
    [
      providerName(),
      props.run.model ? shortModelLabel(props.run.provider, props.run.model) : null,
      t(cloud() ? "chat.workRun.location.cloud" : "chat.workRun.location.local"),
    ]
      .filter((part): part is string => part !== null)
      .join(" · ");
  const session = () => {
    const usage = props.session;
    if (!usage || !Number.isFinite(usage.usedPercent)) return null;
    const percent = Math.min(100, Math.max(0, usage.usedPercent));
    const shown = format.percent(percent / 100);
    return {
      percent,
      detail:
        usage.resetsAt === null
          ? t("chat.workRun.sessionUsage", { percent: shown })
          : t("chat.workRun.sessionUsageResets", {
              percent: shown,
              time: format.date(usage.resetsAt, { hour: "numeric", minute: "2-digit" }),
            }),
    };
  };
  const context = () => {
    const usage = props.run.context;
    if (!usage) return null;
    const percent = Math.min(100, (usage.used / usage.window) * 100);
    return {
      percent,
      detail: t("chat.workRun.contextUsage", {
        used: format.number(usage.used),
        window: format.number(usage.window),
        percent: format.percent(percent / 100),
      }),
    };
  };
  return (
    <section
      class="work-run-card"
      data-status={props.run.status}
      aria-label={t("chat.workRun.label", { provider: providerName(), title: props.run.title })}
    >
      <header class="work-run-header">
        <span class="work-run-mark" data-provider={PROVIDER_LOGO[props.run.provider]}>
          <ProviderLogo provider={PROVIDER_LOGO[props.run.provider]} class="work-run-logo" />
        </span>
        <span class="work-run-heading">
          <span class="work-run-title" title={props.run.title}>
            {props.run.title}
          </span>
          <span class="work-run-subtitle">{subtitle()}</span>
        </span>
        <Badge variant={STATUS_BADGE[props.run.status]} class="work-run-status">
          {statusText(t, props.run, elapsed())}
        </Badge>
      </header>
      <ol class="work-run-steps">
        <For each={props.run.steps} keyed={(step) => step.id}>
          {(step) => (
            <li class="work-run-step" data-kind={step().kind}>
              <span class="work-run-step-provider">{providerName()}</span>
              <StepIcon kind={step().kind} />
              <span class="work-run-step-text">{stepText(t, step())}</span>
              <Show when={step().kind === "link" && props.onOpenLink && props.run.url}>
                {(url) => (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    class="work-run-open"
                    onClick={() => props.onOpenLink?.(url())}
                  >
                    {t("chat.workRun.openSession")}
                    <ExternalLink data-icon="inline-end" aria-hidden="true" />
                  </Button>
                )}
              </Show>
            </li>
          )}
        </For>
      </ol>
      <Show when={session() || context()}>
        <footer class="work-run-usage">
          <Show when={session()}>
            {(ring) => <UsageRing label={t("chat.workRun.session")} percent={ring().percent} detail={ring().detail} />}
          </Show>
          <Show when={context()}>
            {(ring) => <UsageRing label={t("chat.workRun.context")} percent={ring().percent} detail={ring().detail} />}
          </Show>
        </footer>
      </Show>
    </section>
  );
}
