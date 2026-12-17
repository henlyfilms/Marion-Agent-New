import type {
  ClientAgentSummary,
  LearnFromChatResult,
  LearningConflict,
  LearningConflictKind,
  LearningDroppedChange,
  LearningDropReason,
  LearningInstructionSplit,
  LearningOperation,
  LearningOverview,
  LearningRefusal,
  LearningRevision,
  LearningScope,
  LearningSettings,
  LearningSkillProposal,
  LearningTarget,
  LearningUnsplitReason,
  UndoLearningInput,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  SwitchField,
  TriangleAlert,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, For, Show } from "solid-js";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const OPERATION_KEYS = {
  add: "settings.learning.operation.add",
  update: "settings.learning.operation.update",
  merge: "settings.learning.operation.merge",
  retire: "settings.learning.operation.retire",
  confirm: "settings.learning.operation.confirm",
  promote: "settings.learning.operation.promote",
} as const satisfies Record<LearningOperation, AppTextKey>;

const TARGET_KEYS = {
  memory: "settings.learning.target.memory",
  skill: "settings.learning.target.skill",
  lesson: "settings.learning.target.lesson",
} as const satisfies Record<LearningTarget, AppTextKey>;

const DROP_KEYS = {
  locked_rule: "settings.learning.dropped.lockedRule",
  owner_item: "settings.learning.dropped.ownerItem",
  unknown_target: "settings.learning.refusal.missing",
  empty: "settings.learning.refusal.empty",
  regressed: "settings.learning.dropped.regressed",
  full: "settings.learning.dropped.full",
  too_long: "settings.learning.refusal.tooLong",
  expired: "settings.learning.dropped.expired",
  failed: "settings.learning.refusal.failed",
} as const satisfies Record<LearningDropReason, AppTextKey>;

const UNSPLIT_KEYS = {
  "no-sections": "settings.learning.unsplit.noSections",
  "kept-existing": "settings.learning.unsplit.keptExisting",
  "read-only": "settings.learning.unsplit.readOnly",
  "too-large": "settings.learning.unsplit.tooLarge",
} as const satisfies Record<LearningUnsplitReason, AppTextKey>;

const REFUSAL_KEYS = {
  missing: "settings.learning.refusal.missing",
  decided: "settings.learning.refusal.decided",
  locked: "settings.learning.refusal.locked",
  conflict: "settings.learning.refusal.conflict",
  failed: "settings.learning.refusal.failed",
  empty: "settings.learning.refusal.empty",
  full: "settings.learning.refusal.full",
  "too-long": "settings.learning.refusal.tooLong",
} as const satisfies Record<LearningRefusal, AppTextKey>;

const LEARN_NOW_KEYS = {
  started: "settings.learning.learnNow.started",
  busy: "settings.learning.learnNow.busy",
  off: "settings.learning.learnNow.off",
  limit: "settings.learning.learnNow.limit",
  nothing: "settings.learning.learnNow.nothing",
} as const satisfies Record<LearnFromChatResult, AppTextKey>;

const CONFLICT_KEYS = {
  memory: "settings.learning.conflicts.memory",
  skill: "settings.learning.conflicts.skill",
  setting: "settings.learning.conflicts.setting",
} as const satisfies Record<LearningConflictKind, AppTextKey>;

function addedLines(before: string, after: string): string {
  const kept = new Set(before.split("\n").map((line) => line.trim()));
  return after
    .split("\n")
    .filter((line) => line.trim() && !kept.has(line.trim()))
    .join("\n");
}

function SkillProposalCard(props: {
  proposal: LearningSkillProposal;
  agent: string;
  running: string | null;
  onDecide: (proposalId: string, accept: boolean) => Promise<void>;
}) {
  const { t } = useText();
  const busy = () => props.running === `skill:${props.proposal.proposalId}`;
  return (
    <Item class="settings-modal-row">
      <ItemContent>
        <ItemTitle>
          {props.proposal.universal
            ? t("settings.learning.skillProposals.teamSkill", { skill: props.proposal.skillName })
            : props.proposal.skillName}
        </ItemTitle>
        <ItemDescription>{props.agent}</ItemDescription>
        <p class="learning-diff learning-diff-after">
          <span class="learning-diff-label">{t("settings.learning.skillProposals.added")}</span>
          {addedLines(props.proposal.beforeText, props.proposal.afterText)}
        </p>
      </ItemContent>
      <ItemActions>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={busy()}
          aria-label={t("settings.learning.skillProposals.declineLabel", { skill: props.proposal.skillName })}
          onClick={() => void props.onDecide(props.proposal.proposalId, false)}
        >
          {t("settings.learning.skillProposals.decline")}
        </Button>
        <Button
          size="sm"
          type="button"
          disabled={busy()}
          aria-label={t("settings.learning.skillProposals.acceptLabel", { skill: props.proposal.skillName })}
          onClick={() => void props.onDecide(props.proposal.proposalId, true)}
        >
          {t("settings.learning.skillProposals.accept")}
        </Button>
      </ItemActions>
    </Item>
  );
}

function ConflictRow(props: {
  conflict: LearningConflict;
  when: (iso: string) => string;
  running: string | null;
  onRestore: (revisionId: string) => Promise<void>;
}) {
  const { t } = useText();
  const status = () => {
    const conflict = props.conflict;
    if (conflict.restoredAt)
      return t("settings.learning.conflicts.restored", { date: props.when(conflict.restoredAt) });
    return t(conflict.retired ? "settings.learning.conflicts.retired" : "settings.learning.conflicts.flagged", {
      date: props.when(conflict.detectedAt),
    });
  };
  return (
    <Item class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t(CONFLICT_KEYS[props.conflict.kind])}</ItemTitle>
        <ItemDescription>{status()}</ItemDescription>
        <p class="learning-diff learning-diff-after">
          <span class="learning-diff-label">{t("settings.learning.conflicts.kept")}</span>
          {props.conflict.keptText}
        </p>
        <p class="learning-diff learning-diff-before">
          <span class="learning-diff-label">{t("settings.learning.conflicts.marked")}</span>
          {props.conflict.markedText}
        </p>
      </ItemContent>
      <Show when={props.conflict.retired && !props.conflict.restoredAt ? props.conflict.revisionId : null}>
        {(revisionId) => (
          <ItemActions>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={props.running === `revision:${revisionId()}`}
              onClick={() => void props.onRestore(revisionId())}
            >
              {t("settings.learning.conflicts.restore")}
            </Button>
          </ItemActions>
        )}
      </Show>
    </Item>
  );
}

type HistoryEntry =
  | { kind: "batch"; id: string; at: string; revisions: LearningRevision[] }
  | { kind: "dropped"; id: string; at: string; change: LearningDroppedChange };

function historyEntries(
  history: readonly LearningRevision[],
  dropped: readonly LearningDroppedChange[],
): HistoryEntry[] {
  const batches: Extract<HistoryEntry, { kind: "batch" }>[] = [];
  for (const revision of history) {
    const last = batches.at(-1);
    if (last?.revisions[0]?.batchId === revision.batchId) last.revisions.push(revision);
    else batches.push({ kind: "batch", id: revision.id, at: revision.appliedAt, revisions: [revision] });
  }
  const entries: HistoryEntry[] = [
    ...batches,
    ...dropped.map((change) => ({
      kind: "dropped" as const,
      id: change.proposalId,
      at: change.droppedAt,
      change,
    })),
  ];
  return entries.sort((left, right) => right.at.localeCompare(left.at));
}

function undoKey(input: UndoLearningInput): string {
  if ("revisionId" in input) return `revision:${input.revisionId}`;
  return "batchId" in input ? `batch:${input.batchId}` : `split:${input.instructionSplitAgentId}`;
}

function droppedIn(entry: HistoryEntry): LearningDroppedChange | undefined {
  return entry.kind === "dropped" ? entry.change : undefined;
}

function revisionsIn(entry: HistoryEntry): LearningRevision[] {
  return entry.kind === "batch" ? entry.revisions : [];
}

function dateText(format: ReturnType<typeof useText>["format"], iso: string): string {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : format.date(at, { dateStyle: "medium", timeStyle: "short" });
}

function LearningDiff(props: { before: string | null; after: string | null }) {
  const { t } = useText();
  return (
    <>
      <Show when={props.before}>
        {(before) => (
          <p class="learning-diff learning-diff-before">
            <span class="learning-diff-label">{t("settings.learning.diff.before")}</span>
            {before()}
          </p>
        )}
      </Show>
      <Show when={props.after}>
        {(after) => (
          <p class="learning-diff learning-diff-after">
            <span class="learning-diff-label">{t("settings.learning.diff.after")}</span>
            {after()}
          </p>
        )}
      </Show>
    </>
  );
}

function LearningBatch(props: {
  revisions: LearningRevision[];
  title: (revision: LearningRevision) => string;
  running: string | null;
  onUndo: (input: UndoLearningInput) => Promise<void>;
}) {
  const { t, format } = useText();
  const batchId = () => props.revisions[0]?.batchId;
  return (
    <>
      <Show when={props.revisions.length > 1 ? batchId() : undefined}>
        {(id) => (
          <Item class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{t("settings.learning.history.batch", { count: props.revisions.length })}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={
                  props.running === `batch:${id()}` ||
                  props.revisions.every((revision) => revision.rolledBackAt !== null)
                }
                onClick={() => void props.onUndo({ batchId: id() })}
              >
                {t("settings.learning.history.undoBatch")}
              </Button>
            </ItemActions>
          </Item>
        )}
      </Show>
      <For each={props.revisions} keyed={(revision) => revision.id}>
        {(revision) => (
          <Item class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{props.title(revision())}</ItemTitle>
              <ItemDescription>
                <Show
                  when={revision().rolledBackAt}
                  fallback={t("settings.learning.history.applied", { date: dateText(format, revision().appliedAt) })}
                >
                  {(at) => t("settings.learning.history.undone", { date: dateText(format, at()) })}
                </Show>
              </ItemDescription>
              <LearningDiff before={revision().beforeText} after={revision().afterText} />
            </ItemContent>
            <ItemActions>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={props.running === `revision:${revision().id}` || revision().rolledBackAt !== null}
                onClick={() => void props.onUndo({ revisionId: revision().id })}
              >
                {t("settings.learning.history.undo")}
              </Button>
            </ItemActions>
          </Item>
        )}
      </For>
    </>
  );
}

export function SettingsLearningTab() {
  const { t, format, errorMessage } = useText();
  const [overview, setOverview] = createSignal<LearningOverview | null>(null);
  const [agents, setAgents] = createSignal<ClientAgentSummary[]>([]);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [reviewNote, setReviewNote] = createSignal<{ agentId: string; text: string } | null>(null);
  const [running, setRunning] = createSignal<string | null>(null);
  let unsaved = 0;
  let saving: Promise<void> = Promise.resolve();

  async function load(): Promise<void> {
    try {
      const [next, list] = await Promise.all([settingsPort().learning.overview(), settingsPort().agent.listAgents()]);
      setOverview((shown) => (next && shown && unsaved > 0 ? { ...next, settings: shown.settings } : next));
      setAgents(list);
    } catch (failure) {
      setNotice(errorMessage(failure, t("settings.learning.loadFailed")));
    }
  }

  whileSettingsTabActive(() => {
    void load();
    return settingsPort().learning.onChanged(() => void load());
  });

  async function attempt(action: () => Promise<void>): Promise<void> {
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      setNotice(errorMessage(failure, t("settings.learning.failed")));
    }
  }

  async function run(key: string, action: () => Promise<void>): Promise<void> {
    if (running() !== null) return;
    setRunning(key);
    await attempt(action);
    await load();
    setRunning(null);
  }

  function refused(result: { ok: true } | { ok: false; reason: LearningRefusal }): void {
    if (!result.ok) setNotice(t(REFUSAL_KEYS[result.reason]));
  }

  function undo(input: UndoLearningInput): Promise<void> {
    return run(undoKey(input), async () => refused(await settingsPort().learning.undo(input)));
  }

  function saveSettings(change: Partial<LearningSettings>): Promise<void> {
    const current = overview();
    if (!current) return Promise.resolve();
    const settings = { ...current.settings, ...change };
    setOverview({ ...current, settings });
    unsaved += 1;
    saving = saving.then(async () => {
      await attempt(async () => void (await settingsPort().learning.setSettings(settings)));
      unsaved -= 1;
      await load();
    });
    return saving;
  }

  function decideSkillProposal(proposalId: string, accept: boolean): Promise<void> {
    return run(`skill:${proposalId}`, async () =>
      refused(await settingsPort().learning.decideSkillProposal({ proposalId, accept })),
    );
  }

  function setAgentOn(agentId: string, on: boolean): Promise<void> {
    const current = overview()?.settings.agentsOff ?? [];
    const agentsOff = on ? current.filter((id) => id !== agentId) : [...new Set([...current, agentId])];
    return saveSettings({ agentsOff });
  }

  function learnNow(agentId: string): Promise<void> {
    return run(`learn:${agentId}`, async () => {
      const result = await settingsPort().learning.learnFromChat({ agentId });
      setReviewNote({ agentId, text: t(LEARN_NOW_KEYS[result]) });
    });
  }

  function agentName(agentId: string): string {
    return agents().find((agent) => agent.id === agentId)?.name ?? t("settings.learning.scope.unknownAgent");
  }

  function scopeName(scope: LearningScope): string {
    return scope === "universal" ? t("settings.learning.scope.team") : agentName(scope.slice("agent:".length));
  }

  function changeTitle(change: Pick<LearningRevision, "operation" | "target" | "scope">): string {
    return t("settings.learning.change.title", {
      operation: t(OPERATION_KEYS[change.operation]),
      target: t(TARGET_KEYS[change.target]),
      scope: scopeName(change.scope),
    });
  }

  function when(iso: string): string {
    return dateText(format, iso);
  }

  const entries = () => historyEntries(overview()?.history ?? [], overview()?.dropped ?? []);
  const regressions = () => overview()?.regressions ?? [];
  const conflicts = () => overview()?.conflicts ?? [];
  const skillProposals = () => overview()?.skillProposals ?? [];
  const splits = () => overview()?.instructionSplits ?? [];
  const unsplit = () => {
    const agentsByReason = new Map<LearningUnsplitReason, string[]>();
    for (const { agentId, reason } of overview()?.unsplitInstructions ?? [])
      agentsByReason.set(reason, [...(agentsByReason.get(reason) ?? []), agentName(agentId)]);
    return [...agentsByReason].map(([reason, names]) => ({ reason, names }));
  };

  function splitDescription(split: LearningInstructionSplit): string {
    return split.restoredAt
      ? t("settings.learning.split.undone", { date: when(split.restoredAt) })
      : t("settings.learning.split.moved", { files: format.list(split.files), date: when(split.splitAt) });
  }

  return (
    <>
      <SettingsSection title={t("settings.learning.switches.title")} description={t("settings.learning.description")}>
        <ItemGroup class="settings-modal-card">
          <SwitchField
            data-settings-row="settings.learning.enabled.title"
            checked={overview()?.settings.enabled ?? true}
            disabled={!overview()}
            onChange={(checked) => void saveSettings({ enabled: checked })}
            label={t("settings.learning.enabled.title")}
            description={t("settings.learning.enabled.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.learnEveryTurn.title"
            checked={overview()?.settings.learnEveryTurn ?? true}
            disabled={!overview() || overview()?.settings.enabled === false}
            onChange={(checked) => void saveSettings({ learnEveryTurn: checked })}
            label={t("settings.learning.learnEveryTurn.title")}
            description={t("settings.learning.learnEveryTurn.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.consolidation.title"
            checked={overview()?.settings.consolidation ?? true}
            disabled={!overview()}
            onChange={(checked) => void saveSettings({ consolidation: checked })}
            label={t("settings.learning.consolidation.title")}
            description={t("settings.learning.consolidation.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.skillProposals.title"
            checked={overview()?.settings.skillProposals ?? false}
            disabled={!overview() || overview()?.settings.enabled === false}
            onChange={(checked) => void saveSettings({ skillProposals: checked })}
            label={t("settings.learning.skillProposals.title")}
            description={t("settings.learning.skillProposals.description")}
          />
        </ItemGroup>
      </SettingsSection>

      <SettingsSection
        title={t("settings.learning.search.title")}
        description={t("settings.learning.search.description")}
      >
        <ItemGroup class="settings-modal-card">
          <SwitchField
            data-settings-row="settings.learning.channelSearch.title"
            checked={overview()?.settings.channelSearch ?? false}
            disabled={!overview()}
            onChange={(checked) => void saveSettings({ channelSearch: checked })}
            label={t("settings.learning.channelSearch.title")}
            description={t("settings.learning.channelSearch.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.otherChatsSearch.title"
            checked={overview()?.settings.otherChatsSearch ?? false}
            disabled={!overview()}
            onChange={(checked) => void saveSettings({ otherChatsSearch: checked })}
            label={t("settings.learning.otherChatsSearch.title")}
            description={t("settings.learning.otherChatsSearch.description")}
          />
        </ItemGroup>
      </SettingsSection>

      <Show when={skillProposals().length > 0}>
        <SettingsSection
          title={t("settings.learning.skillProposals.sectionTitle")}
          description={t("settings.learning.skillProposals.sectionDescription")}
        >
          <ItemGroup class="settings-modal-card">
            <For each={skillProposals()} keyed={(proposal) => proposal.proposalId}>
              {(proposal) => (
                <SkillProposalCard
                  proposal={proposal()}
                  agent={agentName(proposal().agentId)}
                  running={running()}
                  onDecide={decideSkillProposal}
                />
              )}
            </For>
          </ItemGroup>
        </SettingsSection>
      </Show>

      <Show when={conflicts().length > 0}>
        <SettingsSection
          title={t("settings.learning.conflicts.title")}
          description={t("settings.learning.conflicts.description")}
        >
          <ItemGroup class="settings-modal-card">
            <For each={conflicts()} keyed={(conflict) => conflict.id}>
              {(conflict) => (
                <ConflictRow
                  conflict={conflict()}
                  when={when}
                  running={running()}
                  onRestore={(revisionId) => undo({ revisionId })}
                />
              )}
            </For>
          </ItemGroup>
        </SettingsSection>
      </Show>

      <Show when={regressions().length > 0}>
        <SettingsSection
          title={t("settings.learning.regressions.title")}
          description={t("settings.learning.regressions.description")}
        >
          <ItemGroup class="settings-modal-card">
            <For each={regressions()}>
              {(regression) => (
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{changeTitle(regression)}</ItemTitle>
                    <ItemDescription>
                      {t(
                        regression.reverted
                          ? "settings.learning.regressions.reverted"
                          : "settings.learning.regressions.revertFailed",
                        {
                          before: regression.beforeFailures,
                          after: regression.afterFailures,
                          turns: regression.afterTurns,
                          date: when(regression.checkedAt),
                        },
                      )}
                    </ItemDescription>
                    <LearningDiff before={regression.beforeText} after={regression.afterText} />
                  </ItemContent>
                </Item>
              )}
            </For>
          </ItemGroup>
        </SettingsSection>
      </Show>

      <SettingsSection
        title={t("settings.learning.history.title")}
        description={t("settings.learning.history.description")}
      >
        <ItemGroup class="settings-modal-card">
          <For each={splits()}>
            {(split) => (
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{t("settings.learning.split.title", { agent: agentName(split.agentId) })}</ItemTitle>
                  <ItemDescription>{splitDescription(split)}</ItemDescription>
                  <Show when={split.keptEdited.length > 0}>
                    <ItemDescription>
                      {t("settings.learning.split.keptEdited", { files: format.list(split.keptEdited) })}
                    </ItemDescription>
                  </Show>
                  <Show when={split.editedCopy}>
                    {(path) => (
                      <ItemDescription>{t("settings.learning.split.editedCopy", { path: path() })}</ItemDescription>
                    )}
                  </Show>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={running() === `split:${split.agentId}` || split.restoredAt !== null}
                    onClick={() => void undo({ instructionSplitAgentId: split.agentId })}
                  >
                    {t("settings.learning.history.undo")}
                  </Button>
                </ItemActions>
              </Item>
            )}
          </For>
          <Show
            when={entries().length > 0 || splits().length > 0}
            fallback={
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{t("settings.learning.history.empty")}</ItemDescription>
                </ItemContent>
              </Item>
            }
          >
            <For each={entries()} keyed={(entry) => entry.id}>
              {(entry) => (
                <Show
                  when={droppedIn(entry())}
                  fallback={
                    <LearningBatch
                      revisions={revisionsIn(entry())}
                      title={changeTitle}
                      running={running()}
                      onUndo={undo}
                    />
                  }
                >
                  {(change) => (
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{changeTitle(change())}</ItemTitle>
                        <ItemDescription>
                          {t("settings.learning.history.notSaved", {
                            date: when(change().droppedAt),
                            reason: t(DROP_KEYS[change().reason]),
                          })}
                        </ItemDescription>
                        <Show when={change().text}>
                          {(text) => (
                            <p class="learning-diff">
                              <span class="learning-diff-label">{t("settings.learning.diff.text")}</span>
                              {text()}
                            </p>
                          )}
                        </Show>
                      </ItemContent>
                    </Item>
                  )}
                </Show>
              )}
            </For>
          </Show>
        </ItemGroup>
      </SettingsSection>

      <Show when={unsplit().length > 0}>
        <SettingsSection
          title={t("settings.learning.unsplit.title")}
          description={t("settings.learning.unsplit.description")}
        >
          <ItemGroup class="settings-modal-card">
            <For each={unsplit()} keyed={(group) => group.reason}>
              {(group) => (
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{format.list(group().names)}</ItemTitle>
                    <ItemDescription>{t(UNSPLIT_KEYS[group().reason])}</ItemDescription>
                  </ItemContent>
                </Item>
              )}
            </For>
          </ItemGroup>
        </SettingsSection>
      </Show>

      <SettingsSection
        title={t("settings.learning.agents.title")}
        description={t("settings.learning.agents.description")}
      >
        <ItemGroup class="settings-modal-card">
          <For each={agents()}>
            {(agent) => (
              <Item class="settings-modal-row">
                <ItemContent>
                  <SwitchField
                    checked={!(overview()?.settings.agentsOff ?? []).includes(agent.id)}
                    disabled={!overview() || overview()?.settings.enabled === false}
                    onChange={(checked) => void setAgentOn(agent.id, checked)}
                    label={agent.name}
                    description={
                      <span role="status">
                        {reviewNote()?.agentId === agent.id ? reviewNote()?.text : t("settings.learning.agents.switch")}
                      </span>
                    }
                  />
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={running() === `learn:${agent.id}` || overview()?.settings.enabled === false}
                    onClick={() => void learnNow(agent.id)}
                  >
                    {t("settings.learning.learnNow")}
                  </Button>
                </ItemActions>
              </Item>
            )}
          </For>
        </ItemGroup>
      </SettingsSection>

      <Show when={notice()}>
        {(text) => (
          <Alert tone="danger" role="alert" class="learning-notice">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{text()}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
    </>
  );
}
