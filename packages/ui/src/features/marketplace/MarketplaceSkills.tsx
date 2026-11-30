import { githubSkillUrl, type InstalledSkill } from "@marion/contracts/ipc";
import {
  Button,
  ChevronRight,
  ExternalLink,
  Heading,
  IconButton,
  Input,
  Plus,
  RefreshCw,
  Search,
  Text,
} from "@marion/ui";
import { UniversalSkillBadge } from "@marion/ui/features/conversation/UniversalSkillBadge";
import { groupUniversalSkills } from "@marion/ui/features/conversation/universal-skills";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { DialogAgents, type DialogSkill } from "./MarketplaceAgentsDialog";
import type { BrowseLists } from "./MarketplaceBrowse";
import { SkillMark } from "./MarketplaceParts";
import { createGithubRead, GithubTrustNote, githubLinkOf, githubListings } from "./marketplace-github";
import type { MarketplaceModel } from "./marketplace-model";
import { agentsWith, outdated, useSkillWords } from "./marketplace-skill-state";
import type { MarketplaceNavigation, MarketplaceScope } from "./marketplace-view";

function UpdateButton(props: { model: MarketplaceModel; skill: DialogSkill }) {
  const { t } = useText();
  const old = () =>
    agentsWith(props.model, props.skill.id).filter((agent) =>
      outdated(props.model.installedSkill(agent.id, props.skill.id)),
    );
  return (
    <Show when={old().length > 0}>
      <IconButton
        type="button"
        variant="outline"
        label={t("skill.updateName", { name: props.skill.name })}
        disabled={props.model.skillBusy(props.skill.id)}
        onClick={() =>
          void props.model.updateSkill(
            props.skill,
            old().map((agent) => agent.id),
          )
        }
      >
        <RefreshCw aria-hidden="true" />
      </IconButton>
    </Show>
  );
}

function LibraryRow(props: {
  name: string;
  iconUrl: string | null | undefined;
  line: string | undefined;
  fallback: string;
  universal?: boolean | undefined;
  onOpen: () => void;
  children: JSX.Element;
}) {
  const { t } = useText();
  const mark = () => ({ iconUrl: props.iconUrl ?? null });
  return (
    <li class="marketplace-app-row marketplace-skill-row">
      <Button
        type="button"
        variant="ghost"
        class="marketplace-app-row-hit"
        aria-label={t("marketplace.open", { name: props.name })}
        onClick={props.onOpen}
      />
      <SkillMark skill={mark()} size="md" />
      <span class="marketplace-app-row-copy">
        <span class="marketplace-skill-name">
          <span class="marketplace-app-row-name">{props.name}</span>
          <Show when={props.universal}>
            <UniversalSkillBadge />
          </Show>
        </span>
        <span class={{ "marketplace-app-row-tagline": true, "marketplace-skill-attention": props.line !== undefined }}>
          {props.line ?? props.fallback}
        </span>
      </span>
      <span class="marketplace-app-row-status marketplace-skill-row-actions">{props.children}</span>
    </li>
  );
}

function OwnRows(props: { scope: MarketplaceScope; skills: readonly InstalledSkill[]; universal?: boolean }) {
  const words = useSkillWords(() => props.scope.model);
  return (
    <ul class="marketplace-app-list marketplace-skill-list">
      <For each={props.skills} keyed={(skill) => skill.skillId}>
        {(skill) => (
          <LibraryRow
            name={skill().name}
            iconUrl={null}
            line={words.stateOn(skill().skillId)}
            fallback={words.restingLine(skill())}
            universal={props.universal}
            onOpen={() => props.scope.nav.go({ kind: "localSkill", skillId: skill().skillId })}
          >
            <UpdateButton model={props.scope.model} skill={{ id: skill().skillId, name: skill().name }} />
            <DialogAgents model={props.scope.model} skill={{ id: skill().skillId, name: skill().name }} />
          </LibraryRow>
        )}
      </For>
    </ul>
  );
}

export function MarketplaceSearch(props: {
  nav: MarketplaceNavigation;
  label?: string | undefined;
  placeholder?: string | undefined;
}) {
  const { t } = useText();
  const label = () => props.label ?? t("marketplace.search.label");
  const placeholder = () => props.placeholder ?? props.label ?? t("marketplace.search.placeholder");
  return (
    <label class="search-field marketplace-search">
      <Search aria-hidden="true" />
      <Input
        type="search"
        aria-label={label()}
        placeholder={placeholder()}
        value={props.nav.state.query}
        onInput={(event) => {
          const value = event.currentTarget.value;
          props.nav.set((draft) => {
            draft.query = value;
          });
        }}
      />
    </label>
  );
}

export function GroupHead(props: {
  id: string;
  label: string;
  count?: number | undefined;
  more: boolean;
  onSeeAll: () => void;
}) {
  const { t, format } = useText();
  return (
    <div class="marketplace-skill-group-head">
      <h4 id={props.id} class="marketplace-app-group-title">
        {props.label}
        <Show when={props.count}>
          {(count) => <span class="marketplace-app-group-count">{format.number(count())}</span>}
        </Show>
      </h4>
      <Show when={props.more}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("marketplace.skills.seeAllName", { name: props.label })}
          onClick={props.onSeeAll}
        >
          {t("marketplace.skills.seeAll")}
          <ChevronRight aria-hidden="true" />
        </Button>
      </Show>
    </div>
  );
}

function NoSkills() {
  const { t } = useText();
  return (
    <div class="marketplace-skill-empty">
      <SkillMark skill={{ iconUrl: null }} size="md" />
      <div>
        <Text as="p" variant="body">
          {t("marketplace.skills.none")}
        </Text>
        <Text as="p" variant="body-sm" tone="muted">
          {t("marketplace.skills.noneHint")}
        </Text>
      </div>
    </div>
  );
}

function CreateSkill(props: { model: MarketplaceModel }) {
  const { t } = useText();
  const create = () => (props.model.agents().length > 0 ? props.model.createSkill : undefined);
  return (
    <Show when={create()}>
      {(create) => (
        <Button type="button" size="sm" variant="outline" onClick={() => create()(props.model.activeAgentId())}>
          <Plus aria-hidden="true" />
          {t("skill.toolbar.create")}
        </Button>
      )}
    </Show>
  );
}

function GithubSkills(props: { scope: MarketplaceScope; link: string }) {
  const { t } = useText();
  const model = () => props.scope.model;
  const read = createGithubRead(model, () => props.link);
  const found = () => {
    const value = read();
    return value !== null && value !== "reading" && value.status === "found" ? value.source : null;
  };
  const failed = () => {
    const value = read();
    return value !== null && value !== "reading" && value.status === "failed" ? value.message : null;
  };
  const repository = (owner: string, repo: string) => `${owner}/${repo}`;
  return (
    <section class="marketplace-app-group marketplace-github" aria-labelledby="marketplace-skills-github">
      <Switch>
        <Match when={failed()}>
          {(message) => (
            <div class="marketplace-empty" role="alert">
              <Text as="p" variant="body-sm" tone="muted" id="marketplace-skills-github">
                {message()}
              </Text>
            </div>
          )}
        </Match>
        <Match when={found()}>
          {(source) => (
            <>
              <div class="marketplace-skill-group-head">
                <h4 id="marketplace-skills-github" class="marketplace-app-group-title">
                  {repository(source().owner, source().repo)}
                  <span class="marketplace-app-group-count">{source().skills.length}</span>
                </h4>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t("marketplace.skills.github.openName", {
                    repository: repository(source().owner, source().repo),
                  })}
                  onClick={() => model().openUrl(githubSkillUrl(source()))}
                >
                  {t("marketplace.skills.github.open")}
                  <ExternalLink aria-hidden="true" />
                </Button>
              </div>
              <GithubTrustNote />
              <ul class="marketplace-app-list marketplace-skill-list">
                <For each={githubListings(source())} keyed={(skill) => skill.id}>
                  {(skill) => (
                    <LibraryRow
                      name={skill().name}
                      iconUrl={null}
                      line={undefined}
                      fallback={skill().description}
                      onOpen={() => props.scope.nav.go({ kind: "skill", listing: skill() })}
                    >
                      <DialogAgents model={model()} skill={skill()} />
                    </LibraryRow>
                  )}
                </For>
              </ul>
            </>
          )}
        </Match>
        <Match when={read() === "reading"}>
          <Text as="p" variant="body-sm" tone="muted" role="status" id="marketplace-skills-github">
            {t("marketplace.skills.github.reading")}
          </Text>
        </Match>
      </Switch>
    </section>
  );
}

export function SkillLibrary(props: { scope: MarketplaceScope; lists: BrowseLists; noMatch: JSX.Element }) {
  const { t } = useText();
  const nav = () => props.scope.nav;
  const model = () => props.scope.model;
  const githubLink = () => githubLinkOf(model(), nav().state.query);
  const searchHint = () => (model().readGithubSkills ? t("marketplace.skills.github.search") : undefined);
  const searching = () => nav().state.query.trim() !== "";
  const empty = () => (searching() ? props.noMatch : <NoSkills />);
  const groups = createMemo(() =>
    groupUniversalSkills(props.lists.skills(), (skill) => skill.skillId, model().universalSkillIds?.() ?? new Set()),
  );

  return (
    <div class="marketplace-view marketplace-browse">
      <header class="marketplace-browse-head">
        <div class="marketplace-browse-copy">
          <Heading as="h3" size="lg" class="marketplace-browse-title">
            {t("marketplace.tab.skills")}
          </Heading>
          <Text as="p" variant="body" tone="muted">
            {t("marketplace.description.skills")}
          </Text>
        </div>
        <div class="marketplace-toolbar">
          <MarketplaceSearch nav={nav()} placeholder={searchHint()} />
          <CreateSkill model={model()} />
        </div>
      </header>
      <div class="marketplace-stack">
        <Show
          when={githubLink()}
          fallback={
            <Show when={props.lists.skills().length > 0} fallback={empty()}>
              <Show when={groups().universal.length > 0}>
                <section class="marketplace-app-group" aria-labelledby="marketplace-skills-universal">
                  <GroupHead
                    id="marketplace-skills-universal"
                    label={t("skill.universal.section")}
                    count={groups().universal.length}
                    more={false}
                    onSeeAll={() => undefined}
                  />
                  <OwnRows scope={props.scope} skills={groups().universal} universal={true} />
                </section>
              </Show>
              <Show when={groups().others.length > 0}>
                <section
                  class="marketplace-app-group"
                  aria-label={groups().universal.length > 0 ? undefined : t("marketplace.skills.yours")}
                  aria-labelledby={groups().universal.length > 0 ? "marketplace-skills-yours" : undefined}
                >
                  <Show when={groups().universal.length > 0}>
                    <GroupHead
                      id="marketplace-skills-yours"
                      label={t("marketplace.skills.yours")}
                      count={groups().others.length}
                      more={false}
                      onSeeAll={() => undefined}
                    />
                  </Show>
                  <OwnRows scope={props.scope} skills={groups().others} />
                </section>
              </Show>
            </Show>
          }
        >
          {(link) => <GithubSkills scope={props.scope} link={link()} />}
        </Show>
      </div>
    </div>
  );
}
