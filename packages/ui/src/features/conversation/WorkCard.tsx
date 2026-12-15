import { ProviderLogo, type ProviderLogoVariant } from "@marion/brand";
import { isAgentProvider, providerDisplayName } from "@marion/contracts/agent-providers";
import { type AgentRoleMode, resolveAgentRoleMode } from "@marion/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createMemo, Show } from "solid-js";
import { Badge } from "../../badge";
import { Button } from "../../button";
import type { AgentProfile } from "../../data";
import { ChevronDown } from "../../icons";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { AGENT_ROLE_LABEL, AgentRoleGlyph } from "../agents/AgentRoleBadge";

export type WorkCardState = "running" | "completed" | "failed" | "stopped";

export type WorkCardRole = { kind: "agent"; agent: AgentProfile } | { kind: "builder" };

function workCardRoleMode(role: WorkCardRole): AgentRoleMode {
  return role.kind === "builder" ? "builder" : resolveAgentRoleMode(role.agent);
}

export function useWorkCardLabel(): (role: WorkCardRole | undefined, label: string) => string {
  const { t } = useText();
  return (role, label) =>
    role ? t("chat.workCard.label", { role: t(AGENT_ROLE_LABEL[workCardRoleMode(role)]), label }) : label;
}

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

interface WorkCardToggle {
  expanded: boolean;
  controls: string | undefined;
  label?: string | undefined;
  popup?: "dialog" | undefined;
  disabled?: boolean | undefined;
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
  statusTitle?: string | undefined;
  action?: JSX.Element;
  toggle?: WorkCardToggle | undefined;
  role?: WorkCardRole | undefined;
  onMark?: (() => void) | undefined;
}

function markClicked(event: MouseEvent): boolean {
  return event.target instanceof Element && event.target.closest(".work-run-mark, .work-run-avatar") !== null;
}

function ownerOf(role: WorkCardRole | undefined): AgentProfile | undefined {
  return role?.kind === "agent" ? role.agent : undefined;
}

function WorkCardMark(props: { provider: ProviderLogoVariant | null | undefined; role: WorkCardRole | undefined }) {
  return (
    <Show
      when={ownerOf(props.role)}
      fallback={
        <span class="work-run-mark" data-provider={props.provider ?? "marion"}>
          <ProviderLogo provider={props.provider ?? "marion"} class="work-run-logo" />
        </span>
      }
    >
      {(owner) => <AgentAvatar agent={owner()} class="work-run-avatar" />}
    </Show>
  );
}

function WorkCardRoleBadge(props: { role: WorkCardRole }) {
  const { t } = useText();
  return (
    <Badge variant="secondary" class="work-card-role" data-role={workCardRoleMode(props.role)}>
      <AgentRoleGlyph mode={workCardRoleMode(props.role)} />
      {t(AGENT_ROLE_LABEL[workCardRoleMode(props.role)])}
    </Badge>
  );
}

function WorkCardMarkButton(props: {
  provider: ProviderLogoVariant | null | undefined;
  role: WorkCardRole | undefined;
  onActivate: () => void;
}) {
  const { t } = useText();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      class="work-run-mark-button"
      tabindex={-1}
      aria-haspopup="dialog"
      aria-label={t("chat.trace.title")}
      title={t("chat.trace.title")}
      onClick={() => props.onActivate()}
    >
      <WorkCardMark provider={props.provider} role={props.role} />
    </Button>
  );
}

function WorkCardHeading(props: WorkCardHeaderProps & { markAction?: (() => void) | undefined }) {
  return (
    <>
      <Show when={props.markAction} fallback={<WorkCardMark provider={props.provider} role={props.role} />}>
        {(action) => <WorkCardMarkButton provider={props.provider} role={props.role} onActivate={action()} />}
      </Show>
      <span class="work-run-heading">
        <span class="work-run-title-line">
          <span class="work-run-title" title={props.titleText}>
            {props.title}
          </span>
          <Show when={props.toggle && !props.toggle.popup && !props.toggle.disabled}>
            <ChevronDown class="work-run-toggle-icon" aria-hidden="true" />
          </Show>
        </span>
        <Show when={props.subtitleText || ownerOf(props.role)?.name}>
          <span class="work-run-subtitle" title={ownerSubtitle(props)}>
            <Show when={ownerOf(props.role)?.name}>
              {(name) => (
                <>
                  <span class="work-card-agent-name">{name()}</span>
                  <Show when={props.subtitleText}>{" · "}</Show>
                </>
              )}
            </Show>
            {props.subtitle}
          </span>
        </Show>
      </span>
    </>
  );
}

function ownerSubtitle(props: WorkCardHeaderProps): string {
  return workCardSubtitle([ownerOf(props.role)?.name, props.subtitleText]);
}

export function WorkCardHeader(props: WorkCardHeaderProps) {
  return (
    <header class="work-run-header">
      <Show
        when={props.toggle}
        fallback={
          <span class="work-run-heading-group">
            <WorkCardHeading {...props} markAction={props.onMark} />
          </span>
        }
      >
        {(toggle) => (
          <Button
            type="button"
            variant="ghost"
            class="work-run-heading-group work-run-heading-button"
            aria-expanded={toggle().popup || toggle().disabled ? undefined : toggle().expanded ? "true" : "false"}
            aria-controls={toggle().expanded ? toggle().controls : undefined}
            aria-haspopup={toggle().popup}
            aria-label={toggle().disabled ? undefined : toggle().label}
            disabled={toggle().disabled}
            data-expanded={toggle().expanded ? "" : undefined}
            onClick={(event) => {
              if (props.onMark && markClicked(event)) {
                props.onMark();
                return;
              }
              toggle().onActivate();
            }}
          >
            <WorkCardHeading {...props} />
          </Button>
        )}
      </Show>
      <Show when={props.role}>{(role) => <WorkCardRoleBadge role={role()} />}</Show>
      {props.extra}
      {props.meters}
      {props.trace}
      <Badge variant={STATE_BADGE[props.state]} class="work-run-status" title={props.statusTitle}>
        <Show when={props.state === "running"}>
          <span class="work-run-pulse" aria-hidden="true" />
        </Show>
        {props.status}
      </Badge>
      {props.action}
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
