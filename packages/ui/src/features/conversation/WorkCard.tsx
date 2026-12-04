import { ProviderLogo, type ProviderLogoVariant } from "@marion/brand";
import { isAgentProvider, providerDisplayName } from "@marion/contracts/agent-providers";
import type { JSX } from "@solidjs/web";
import { createMemo, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button } from "../../button";
import { ChevronDown } from "../../icons";

export type WorkCardState = "running" | "completed" | "failed" | "stopped";

const STATE_BADGE = {
  running: "primary-light",
  completed: "success-light",
  failed: "destructive-light",
  stopped: "secondary",
} as const satisfies Record<WorkCardState, string>;

export function workCardSubtitle(parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string" && part.trim() !== "").join(" · ");
}

export function workCardProviderLogo(provider: string | null | undefined): ProviderLogoVariant | null {
  return isAgentProvider(provider) ? provider : null;
}

export function workCardProviderName(provider: string): string {
  return isAgentProvider(provider) ? providerDisplayName(provider) : provider;
}

export interface WorkCardToggle {
  expanded: boolean;
  controls: string | undefined;
  label?: string | undefined;
  popup?: "dialog" | undefined;
  onActivate: () => void;
}

export interface WorkCardHeaderProps {
  provider: ProviderLogoVariant | null | undefined;
  title: JSX.Element;
  titleText: string;
  subtitle: JSX.Element;
  subtitleText: string;
  meters?: JSX.Element;
  extra?: JSX.Element;
  trace?: JSX.Element;
  state: WorkCardState;
  status: string;
  toggle?: WorkCardToggle | undefined;
}

function WorkCardMark(props: { provider: ProviderLogoVariant | null | undefined }) {
  return (
    <span class="work-run-mark" data-provider={props.provider ?? "marion"}>
      <ProviderLogo provider={props.provider ?? "marion"} class="work-run-logo" />
    </span>
  );
}

function WorkCardHeading(props: WorkCardHeaderProps) {
  return (
    <>
      <WorkCardMark provider={props.provider} />
      <span class="work-run-heading">
        <span class="work-run-title-line">
          <span class="work-run-title" title={props.titleText}>
            {props.title}
          </span>
          <Show when={props.toggle && !props.toggle.popup}>
            <ChevronDown class="work-run-toggle-icon" aria-hidden="true" />
          </Show>
        </span>
        <Show when={props.subtitleText}>
          <span class="work-run-subtitle" title={props.subtitleText}>
            {props.subtitle}
          </span>
        </Show>
      </span>
    </>
  );
}

export function WorkCardHeader(props: WorkCardHeaderProps) {
  return (
    <header class="work-run-header">
      <Show
        when={props.toggle}
        fallback={
          <span class="work-run-heading-group">
            <WorkCardHeading {...props} />
          </span>
        }
      >
        {(toggle) => (
          <Button
            type="button"
            variant="ghost"
            class="work-run-heading-group work-run-heading-button"
            aria-expanded={toggle().popup ? undefined : toggle().expanded ? "true" : "false"}
            aria-controls={toggle().expanded ? toggle().controls : undefined}
            aria-haspopup={toggle().popup}
            aria-label={toggle().label}
            data-expanded={toggle().expanded ? "" : undefined}
            onClick={() => toggle().onActivate()}
          >
            <WorkCardHeading {...props} />
          </Button>
        )}
      </Show>
      {props.extra}
      {props.meters}
      {props.trace}
      <Badge variant={STATE_BADGE[props.state]} class="work-run-status">
        <Show when={props.state === "running"}>
          <span class="work-run-pulse" aria-hidden="true" />
        </Show>
        {props.status}
      </Badge>
    </header>
  );
}

export function WorkCardCollapse(props: { open: boolean; id?: string | undefined; children: JSX.Element }) {
  const mounted = createMemo<boolean>((previous) => previous === true || props.open);
  return (
    <div
      class="work-card-collapse"
      data-open={props.open ? "" : undefined}
      aria-hidden={props.open ? undefined : "true"}
      inert={props.open ? undefined : true}
    >
      <div id={props.id} class="work-card-collapse-inner">
        <div class="work-card-collapse-body">
          <Show when={mounted()}>{props.children}</Show>
        </div>
      </div>
    </div>
  );
}
