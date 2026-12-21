import { ProviderLogo } from "@marion/brand";
import type {
  ConversationCouncil,
  ConversationCouncilMember,
  ConversationWorkRun,
  CouncilAgreement,
  CouncilProvider,
} from "@marion/contracts/ipc";
import type { AppTextKey, AppTranslate } from "@marion/i18n";
import { Badge, Button, ChevronDown, CircleCheck, Scale, TriangleAlert } from "@marion/ui";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { AgentProfile } from "../../data";
import { useText } from "../../text";
import { MarkdownMessageText } from "./MarkdownMessageText";
import { createClock, timeOf, useDuration } from "./Subagents";
import { shortModelLabel } from "./short-model-label";
import { WorkCardCollapse } from "./WorkCard";

const MEMBER_NAME = {
  claude: "chat.council.provider.claude",
  codex: "chat.council.provider.codex",
  antigravity: "chat.council.provider.antigravity",
} as const satisfies Record<CouncilProvider, AppTextKey>;

const STATUS_BADGE = {
  running: "primary-light",
  completed: "success-light",
  failed: "destructive-light",
  stopped: "secondary",
} as const satisfies Record<ConversationWorkRun["status"], string>;

export interface CouncilCardProps {
  run: ConversationWorkRun;
  council: ConversationCouncil;
  agents: AgentProfile[];
  onSelectAgent: (agentId: string) => void;
  onOpenLink?: ((url: string) => void) | undefined;
}

function statusText(t: AppTranslate, run: ConversationWorkRun, council: ConversationCouncil, time: string): string {
  switch (run.status) {
    case "running":
      return council.members.some((member) => member.status === "reviewing")
        ? t("chat.council.status.voting", { time })
        : t("chat.council.status.answering", { time });
    case "completed":
      return t("chat.council.status.done", { time });
    case "failed":
      return t("chat.council.status.failed", { time });
    case "stopped":
      return t("chat.council.status.stopped", { time });
  }
}

function resultText(t: AppTranslate, agreement: CouncilAgreement, name: string | null): string {
  switch (agreement) {
    case "unanimous":
      return name ? t("chat.council.result.unanimous", { name }) : t("chat.council.result.unanimousTie");
    case "majority":
      return name ? t("chat.council.result.majority", { name }) : t("chat.council.result.majorityTie");
    case "split":
      return t("chat.council.result.split");
    case "single":
      return t("chat.council.result.single", { name: name ?? "" });
  }
}

function memberText(t: AppTranslate, member: ConversationCouncilMember, live: boolean, voted: boolean): string {
  if (member.status === "failed") return member.error ?? t("chat.council.member.noVote");
  if (member.vote)
    return member.vote === member.provider
      ? t("chat.council.member.votedOwn")
      : t("chat.council.member.voted", { name: t(MEMBER_NAME[member.vote]) });
  if (member.status === "done") return t(voted ? "chat.council.member.noVote" : "chat.council.member.answered");
  if (!live) return t(member.answer ? "chat.council.member.answered" : "chat.council.member.stopped");
  if (member.status === "reviewing") return t("chat.council.member.reviewing");
  return t(member.status === "answered" ? "chat.council.member.answered" : "chat.council.member.answering");
}

function CouncilMemberRow(props: {
  member: ConversationCouncilMember;
  live: boolean;
  chosen: boolean;
  voted: boolean;
  votes: number;
  agents: AgentProfile[];
  onSelectAgent: (agentId: string) => void;
  onOpenLink?: ((url: string) => void) | undefined;
}) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  const panelId = createUniqueId();
  const name = () => t(MEMBER_NAME[props.member.provider]);
  const busy = () => props.live && (props.member.status === "answering" || props.member.status === "reviewing");
  const model = () => (props.member.model ? shortModelLabel(props.member.provider, props.member.model) : null);
  return (
    <li
      class="council-member"
      data-status={props.member.status}
      data-busy={busy() ? "" : undefined}
      data-chosen={props.chosen ? "" : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        class="council-member-row"
        aria-expanded={props.member.answer ? (open() ? "true" : "false") : undefined}
        aria-controls={open() ? panelId : undefined}
        aria-label={props.member.answer ? t("chat.council.member.show", { name: name() }) : undefined}
        disabled={!props.member.answer}
        data-expanded={open() ? "" : undefined}
        onClick={() => setOpen((shown) => !shown)}
      >
        <span class="council-mark" data-provider={props.member.provider}>
          <ProviderLogo provider={props.member.provider} class="council-logo" />
        </span>
        <span class="council-member-heading">
          <span class="council-member-name">
            {name()}
            <Show when={model()}>{(label) => <span class="council-member-model">{label()}</span>}</Show>
          </span>
          <span class="council-member-state" title={memberText(t, props.member, props.live, props.voted)}>
            {memberText(t, props.member, props.live, props.voted)}
          </span>
        </span>
        <Show when={props.votes > 0}>
          <Badge variant={props.chosen ? "success-light" : "secondary"} class="council-votes">
            {t("chat.council.votes", { count: props.votes })}
          </Badge>
        </Show>
        <Show when={props.member.status === "failed"}>
          <TriangleAlert class="council-member-warning" aria-hidden="true" />
        </Show>
        <Show when={props.member.answer}>
          <ChevronDown class="council-chevron" aria-hidden="true" />
        </Show>
      </Button>
      <Show when={props.member.answer}>
        {(answer) => (
          <WorkCardCollapse open={open()} id={panelId}>
            <div class="council-answer">
              <MarkdownMessageText
                body={answer()}
                agents={props.agents}
                onSelectAgent={props.onSelectAgent}
                onOpenLink={(url) => props.onOpenLink?.(url)}
                remoteContent={false}
              />
              <Show when={props.member.objection}>
                {(objection) => (
                  <p class="council-objection">
                    <strong>{t("chat.council.member.objection")}</strong> {objection()}
                  </p>
                )}
              </Show>
            </div>
          </WorkCardCollapse>
        )}
      </Show>
    </li>
  );
}

export function CouncilCard(props: CouncilCardProps) {
  const { t } = useText();
  const duration = useDuration();
  const live = () => props.run.status === "running";
  const now = createClock(live);
  const elapsed = () => duration(timeOf(props.run.endedAt, now()) - timeOf(props.run.startedAt, now()));
  const members = () => props.council.members;
  const votesFor = (provider: CouncilProvider) => members().filter((member) => member.vote === provider).length;
  const result = () => {
    const { agreement, choice } = props.council;
    if (props.run.status === "failed") return props.run.error;
    return agreement ? resultText(t, agreement, choice ? t(MEMBER_NAME[choice]) : null) : null;
  };
  return (
    <section
      class="council-card"
      data-status={props.run.status}
      aria-label={t("chat.council.label", { title: props.run.title })}
    >
      <header class="council-header">
        <span class="council-seats" aria-hidden="true">
          <For each={members()} keyed={(member) => member.provider}>
            {(member) => (
              <span class="council-mark" data-provider={member().provider}>
                <ProviderLogo provider={member().provider} class="council-logo" />
              </span>
            )}
          </For>
        </span>
        <span class="council-title" title={props.run.title}>
          {props.run.title}
        </span>
        <Badge variant={STATUS_BADGE[props.run.status]} class="council-status">
          <Show when={live()}>
            <span class="work-run-pulse" aria-hidden="true" />
          </Show>
          {statusText(t, props.run, props.council, elapsed())}
        </Badge>
      </header>
      <ul class="council-members">
        <For each={members()} keyed={(member) => member.provider}>
          {(member) => (
            <CouncilMemberRow
              member={member()}
              live={live()}
              voted={members().some((other) => other.vote !== null)}
              chosen={!live() && props.council.choice === member().provider && props.council.agreement !== "single"}
              votes={live() ? 0 : votesFor(member().provider)}
              agents={props.agents}
              onSelectAgent={props.onSelectAgent}
              onOpenLink={props.onOpenLink}
            />
          )}
        </For>
      </ul>
      <div class="council-result-slot" data-open={result() ? "" : undefined}>
        <div class="council-result-inner" role="status">
          <Show when={result()}>
            {(text) => (
              <p class="council-result" data-agreement={props.council.agreement ?? "none"}>
                <Show
                  when={props.council.agreement === "unanimous" || props.council.agreement === "majority"}
                  fallback={<Scale aria-hidden="true" />}
                >
                  <CircleCheck aria-hidden="true" />
                </Show>
                <span>{text()}</span>
              </p>
            )}
          </Show>
        </div>
      </div>
    </section>
  );
}
