import type {
  ClientAgentSummary,
  LearnFromChatResult,
  LearningInstructionSplit,
  LearningOperation,
  LearningOverview,
  LearningProposal,
  LearningRefusal,
  LearningRevision,
  LearningScope,
  LearningSettings,
  LearningSignal,
  LearningTarget,
  UndoLearningInput,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  CircleCheck,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  SwitchField,
  Textarea,
  TriangleAlert,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, For, onSettled, Show } from "solid-js";
import { useNavigation } from "../../navigation";
import { settingsPort } from "./settings-port";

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

const SIGNAL_KEYS = {
  explicit: "settings.learning.signal.explicit",
  correction: "settings.learning.signal.correction",
  verified_outcome: "settings.learning.signal.verifiedOutcome",
  repeated_failure: "settings.learning.signal.repeatedFailure",
  consolidation: "settings.learning.signal.consolidation",
  expiry: "settings.learning.signal.expiry",
} as const satisfies Record<LearningSignal, AppTextKey>;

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

interface HistoryBatch {
  batchId: string;
  revisions: LearningRevision[];
}

function historyBatches(history: readonly LearningRevision[]): HistoryBatch[] {
  const batches: HistoryBatch[] = [];
  for (const revision of history) {
    const last = batches.at(-1);
    if (last?.batchId === revision.batchId) last.revisions.push(revision);
    else batches.push({ batchId: revision.batchId, revisions: [revision] });
  }
  return batches;
}

export function SettingsLearningTab() {
  const { t, format, errorMessage } = useText();
  const navigation = useNavigation();
  const [overview, setOverview] = createSignal<LearningOverview | null>(null);
  const [agents, setAgents] = createSignal<ClientAgentSummary[]>([]);
  const [editing, setEditing] = createSignal<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = createSignal<{ tone: "success" | "danger"; text: string } | null>(null);
  const [busy, setBusy] = createSignal(false);

  async function load(): Promise<void> {
    try {
      const [next, list] = await Promise.all([settingsPort().learning.overview(), settingsPort().agent.listAgents()]);
      setOverview(next);
      setAgents(list);
    } catch (failure) {
      setNotice({ tone: "danger", text: errorMessage(failure, t("settings.learning.loadFailed")) });
    }
  }

  onSettled(() => {
    void load();
    return settingsPort().learning.onChanged(() => void load());
  });

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      setNotice({ tone: "danger", text: errorMessage(failure, t("settings.learning.failed")) });
    } finally {
      setBusy(false);
      await load();
    }
  }

  function refused(result: { ok: true } | { ok: false; reason: LearningRefusal }): void {
    if (!result.ok) setNotice({ tone: "danger", text: t(REFUSAL_KEYS[result.reason]) });
  }

  function decide(proposal: LearningProposal, decision: "approve" | "reject", text?: string): Promise<void> {
    return run(async () => {
      const result = await settingsPort().learning.decide({
        proposalId: proposal.id,
        decision,
        ...(text === undefined ? {} : { text }),
      });
      refused(result);
      if (result.ok) setEditing(null);
    });
  }

  function undo(input: UndoLearningInput): Promise<void> {
    return run(async () => refused(await settingsPort().learning.undo(input)));
  }

  function saveSettings(change: Partial<LearningSettings>): Promise<void> {
    const current = overview()?.settings;
    if (!current) return Promise.resolve();
    return run(async () => {
      await settingsPort().learning.setSettings({ ...current, ...change });
    });
  }

  function setAgentOn(agentId: string, on: boolean): Promise<void> {
    const current = overview()?.settings.agentsOff ?? [];
    const agentsOff = on ? current.filter((id) => id !== agentId) : [...new Set([...current, agentId])];
    return saveSettings({ agentsOff });
  }

  function learnNow(agentId: string): Promise<void> {
    return run(async () => {
      const result = await settingsPort().learning.learnFromChat({ agentId });
      setNotice({ tone: result === "started" ? "success" : "danger", text: t(LEARN_NOW_KEYS[result]) });
    });
  }

  function agentName(agentId: string): string {
    return agents().find((agent) => agent.id === agentId)?.name ?? t("settings.learning.scope.unknownAgent");
  }

  function scopeName(scope: LearningScope): string {
    return scope === "universal" ? t("settings.learning.scope.team") : agentName(scope.slice("agent:".length));
  }

  function proposalTitle(proposal: Pick<LearningProposal, "operation" | "target" | "scope">): string {
    return t("settings.learning.proposal.title", {
      operation: t(OPERATION_KEYS[proposal.operation]),
      target: t(TARGET_KEYS[proposal.target]),
      scope: scopeName(proposal.scope),
    });
  }

  function when(iso: string): string {
    const at = Date.parse(iso);
    return Number.isNaN(at) ? iso : format.date(at, { dateStyle: "medium", timeStyle: "short" });
  }

  const pending = () => overview()?.pending ?? [];
  const batches = () => historyBatches(overview()?.history ?? []);
  const regressions = () => overview()?.regressions ?? [];
  const splits = () => overview()?.instructionSplits ?? [];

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
            disabled={busy() || !overview()}
            onChange={(checked) => void saveSettings({ enabled: checked })}
            label={t("settings.learning.enabled.title")}
            description={t("settings.learning.enabled.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.autoSave.title"
            checked={overview()?.settings.autoSaveMemories ?? true}
            disabled={busy() || !overview()}
            onChange={(checked) => void saveSettings({ autoSaveMemories: checked })}
            label={t("settings.learning.autoSave.title")}
            description={t("settings.learning.autoSave.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.learnEveryTurn.title"
            checked={overview()?.settings.learnEveryTurn ?? false}
            disabled={busy() || !overview() || overview()?.settings.enabled === false}
            onChange={(checked) =>
              void saveSettings(checked ? { learnEveryTurn: true, autoSaveMemories: true } : { learnEveryTurn: false })
            }
            label={t("settings.learning.learnEveryTurn.title")}
            description={t("settings.learning.learnEveryTurn.description")}
          />
          <SwitchField
            data-settings-row="settings.learning.consolidation.title"
            checked={overview()?.settings.consolidation ?? false}
            disabled={busy() || !overview()}
            onChange={(checked) => void saveSettings({ consolidation: checked })}
            label={t("settings.learning.consolidation.title")}
            description={t("settings.learning.consolidation.description")}
          />
        </ItemGroup>
      </SettingsSection>

      <SettingsSection
        title={t("settings.learning.pending.title", { count: overview()?.pendingCount ?? 0 })}
        description={t("settings.learning.pending.description")}
      >
        <ItemGroup class="settings-modal-card">
          <Show
            when={pending().length > 0}
            fallback={
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{t("settings.learning.pending.empty")}</ItemDescription>
                </ItemContent>
              </Item>
            }
          >
            <For each={pending()}>
              {(proposal) => (
                <Item class="settings-modal-row learning-proposal">
                  <ItemContent>
                    <ItemTitle>{proposalTitle(proposal)}</ItemTitle>
                    <ItemDescription>
                      {t("settings.learning.proposal.meta", {
                        signal: t(SIGNAL_KEYS[proposal.signal]),
                        date: when(proposal.createdAt),
                      })}
                    </ItemDescription>
                    <Show when={proposal.beforeText}>
                      {(before) => (
                        <p class="learning-diff learning-diff-before">
                          <span class="learning-diff-label">{t("settings.learning.diff.before")}</span>
                          {before()}
                        </p>
                      )}
                    </Show>
                    <Show
                      when={editing()?.id === proposal.id ? editing() : undefined}
                      fallback={
                        <Show when={proposal.text}>
                          <p class="learning-diff learning-diff-after">
                            <span class="learning-diff-label">{t("settings.learning.diff.after")}</span>
                            {proposal.text}
                          </p>
                        </Show>
                      }
                    >
                      {(draft) => (
                        <Textarea
                          aria-label={t("settings.learning.edit.label")}
                          value={draft().text}
                          maxlength={600}
                          rows={3}
                          onInput={(event) => setEditing({ id: proposal.id, text: event.currentTarget.value })}
                        />
                      )}
                    </Show>
                    <Show when={proposal.reason}>
                      <ItemDescription>
                        {t("settings.learning.proposal.reason", { reason: proposal.reason })}
                      </ItemDescription>
                    </Show>
                    <Show when={proposal.evidence.length > 0}>
                      <div class="learning-evidence">
                        <For each={proposal.evidence}>
                          {(ref, index) => (
                            <Button
                              variant="link"
                              size="sm"
                              type="button"
                              onClick={() => navigation.selectGlobalSearchMessage(ref.agentId, ref.messageId)}
                            >
                              {t("settings.learning.evidence.open", { number: index() + 1 })}
                            </Button>
                          )}
                        </For>
                      </div>
                    </Show>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy()}
                      onClick={() => void decide(proposal, "reject")}
                    >
                      {t("settings.learning.reject")}
                    </Button>
                    <Show
                      when={editing()?.id === proposal.id ? editing() : undefined}
                      fallback={
                        <Show when={proposal.operation !== "retire" && proposal.target !== "skill"}>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={busy()}
                            onClick={() => setEditing({ id: proposal.id, text: proposal.text })}
                          >
                            {t("settings.learning.edit")}
                          </Button>
                        </Show>
                      }
                    >
                      {(draft) => (
                        <Button
                          size="sm"
                          type="button"
                          disabled={busy() || draft().text.trim().length === 0}
                          onClick={() => void decide(proposal, "approve", draft().text)}
                        >
                          {t("settings.learning.editApprove")}
                        </Button>
                      )}
                    </Show>
                    <Show when={editing()?.id !== proposal.id}>
                      <Button
                        size="sm"
                        type="button"
                        disabled={busy()}
                        onClick={() => void decide(proposal, "approve")}
                      >
                        {t("settings.learning.approve")}
                      </Button>
                    </Show>
                  </ItemActions>
                </Item>
              )}
            </For>
          </Show>
        </ItemGroup>
      </SettingsSection>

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
                    <ItemTitle>{proposalTitle(regression)}</ItemTitle>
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
                    <Show when={regression.beforeText}>
                      {(before) => (
                        <p class="learning-diff learning-diff-before">
                          <span class="learning-diff-label">{t("settings.learning.diff.before")}</span>
                          {before()}
                        </p>
                      )}
                    </Show>
                    <Show when={regression.afterText}>
                      {(after) => (
                        <p class="learning-diff learning-diff-after">
                          <span class="learning-diff-label">{t("settings.learning.diff.after")}</span>
                          {after()}
                        </p>
                      )}
                    </Show>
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
                    disabled={busy() || split.restoredAt !== null}
                    onClick={() => void undo({ instructionSplitAgentId: split.agentId })}
                  >
                    {t("settings.learning.history.undo")}
                  </Button>
                </ItemActions>
              </Item>
            )}
          </For>
          <Show
            when={batches().length > 0 || splits().length > 0}
            fallback={
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{t("settings.learning.history.empty")}</ItemDescription>
                </ItemContent>
              </Item>
            }
          >
            <For each={batches()}>
              {(batch) => (
                <>
                  <Show when={batch.revisions.length > 1}>
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{t("settings.learning.history.batch", { count: batch.revisions.length })}</ItemTitle>
                      </ItemContent>
                      <ItemActions>
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          disabled={busy() || batch.revisions.every((revision) => revision.rolledBackAt !== null)}
                          onClick={() => void undo({ batchId: batch.batchId })}
                        >
                          {t("settings.learning.history.undoBatch")}
                        </Button>
                      </ItemActions>
                    </Item>
                  </Show>
                  <For each={batch.revisions}>
                    {(revision) => (
                      <Item class="settings-modal-row">
                        <ItemContent>
                          <ItemTitle>{proposalTitle(revision)}</ItemTitle>
                          <ItemDescription>
                            {revision.rolledBackAt
                              ? t("settings.learning.history.undone", { date: when(revision.rolledBackAt) })
                              : t("settings.learning.history.applied", { date: when(revision.appliedAt) })}
                          </ItemDescription>
                          <Show when={revision.beforeText}>
                            {(before) => (
                              <p class="learning-diff learning-diff-before">
                                <span class="learning-diff-label">{t("settings.learning.diff.before")}</span>
                                {before()}
                              </p>
                            )}
                          </Show>
                          <Show when={revision.afterText}>
                            {(after) => (
                              <p class="learning-diff learning-diff-after">
                                <span class="learning-diff-label">{t("settings.learning.diff.after")}</span>
                                {after()}
                              </p>
                            )}
                          </Show>
                        </ItemContent>
                        <ItemActions>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={busy() || revision.rolledBackAt !== null}
                            onClick={() => void undo({ revisionId: revision.id })}
                          >
                            {t("settings.learning.history.undo")}
                          </Button>
                        </ItemActions>
                      </Item>
                    )}
                  </For>
                </>
              )}
            </For>
          </Show>
        </ItemGroup>
      </SettingsSection>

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
                    disabled={busy() || !overview() || overview()?.settings.enabled === false}
                    onChange={(checked) => void setAgentOn(agent.id, checked)}
                    label={agent.name}
                    description={t("settings.learning.agents.switch")}
                  />
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={busy() || overview()?.settings.enabled === false}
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
        {(current) => (
          <Alert tone={current().tone} role={current().tone === "danger" ? "alert" : "status"}>
            <AlertIcon>
              <Show when={current().tone === "success"} fallback={<TriangleAlert aria-hidden="true" />}>
                <CircleCheck aria-hidden="true" />
              </Show>
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{current().text}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
    </>
  );
}
