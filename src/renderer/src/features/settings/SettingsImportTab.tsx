import type {
  MarionImportAction,
  MarionImportAgentPreview,
  MarionImportChange,
  MarionImportNormalization,
  MarionImportNormalizationId,
  MarionImportPreview,
  MarionImportResult,
  MarionStatsImportResult,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  Checkbox,
  CircleCheck,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  TriangleAlert,
} from "@marion/ui";
import { statsCount } from "@marion/ui/features/stats/stats-view";
import { useText } from "@marion/ui/text";
import { createSignal, createStore, For, onCleanup, Show } from "solid-js";
import { settingsPort } from "./settings-port";

const ACTION_KEYS = {
  create: "settings.import.agent.create",
  update: "settings.import.agent.update",
  skip: "settings.import.agent.skip",
} as const satisfies Record<MarionImportAction, AppTextKey>;

const CHANGE_KEYS = {
  "medium-effort": "settings.import.change.mediumEffort",
  "short-names": "settings.import.change.shortNames",
  "label-from-name": "settings.import.change.labelFromName",
  "disable-past-one-time-routines": "settings.import.change.pastRoutines",
  "disable-old-path-routines": "settings.import.change.oldPathRoutines",
} as const satisfies Record<MarionImportNormalizationId, AppTextKey>;

const SHOWS_FROM: ReadonlySet<MarionImportNormalizationId> = new Set(["medium-effort", "short-names"]);

export function SettingsImportTab() {
  const text = useText();
  const { t, format, errorMessage } = text;
  const [preview, setPreview] = createSignal<MarionImportPreview | null>(null);
  const [chosen, setChosen] = createSignal<ReadonlySet<MarionImportNormalizationId>>(new Set());
  const [result, setResult] = createSignal<MarionImportResult | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [stats, setStats] = createStore<{
    result: MarionStatsImportResult | null;
    error: string | null;
    busy: boolean;
  }>({ result: null, error: null, busy: false });

  onCleanup(() => {
    const current = preview();
    if (current) void settingsPort().marionImport.discard(current.token);
  });

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure, t("settings.import.marion.failed")));
    } finally {
      setBusy(false);
    }
  }

  function choose(): Promise<void> {
    return run(async () => {
      const previous = preview();
      if (previous) await settingsPort().marionImport.discard(previous.token);
      setPreview(null);
      setResult(null);
      const next = await settingsPort().marionImport.choose();
      if (!next) return;
      setChosen(new Set(next.normalizations.map((entry) => entry.id)));
      setPreview(next);
    });
  }

  function apply(current: MarionImportPreview): Promise<void> {
    return run(async () => {
      const done = await settingsPort().marionImport.apply({
        token: current.token,
        normalizations: [...chosen()],
      });
      setResult(done);
      if (done.status === "done") setPreview(null);
    });
  }

  function cancel(current: MarionImportPreview): Promise<void> {
    return run(async () => {
      await settingsPort().marionImport.discard(current.token);
      setPreview(null);
    });
  }

  async function importStats(): Promise<void> {
    setStats((draft) => {
      draft.busy = true;
      draft.error = null;
    });
    try {
      const result = await settingsPort().marionStats.importStats();
      if (result)
        setStats((draft) => {
          draft.result = result;
        });
    } catch (failure) {
      const message = errorMessage(failure, t("settings.import.stats.failed"));
      setStats((draft) => {
        draft.error = message;
      });
    } finally {
      setStats((draft) => {
        draft.busy = false;
      });
    }
  }

  function statsLine(done: MarionStatsImportResult): string {
    return t("settings.import.stats.done", {
      agents: statsCount("stats.count.agents", done.read.agents, text),
      messages: statsCount("stats.count.messages", done.read.messages, text),
      runs: statsCount("stats.count.runs", done.read.runs, text),
      newMessages: statsCount("stats.count.messages", done.added.messages, text),
      newRuns: statsCount("stats.count.runs", done.added.runs, text),
    });
  }

  function toggle(id: MarionImportNormalizationId, on: boolean): void {
    const next = new Set(chosen());
    if (on) next.add(id);
    else next.delete(id);
    setChosen(next);
  }

  function agentLine(agent: MarionImportAgentPreview): string {
    const parts = [
      t(ACTION_KEYS[agent.action]),
      t("settings.import.count.memories", { count: agent.memories }),
      t("settings.import.count.skills", { count: agent.skills }),
      t("settings.import.count.routines", { count: agent.routines }),
    ];
    if (agent.duplicates > 0) parts.push(t("settings.import.count.duplicates", { count: agent.duplicates }));
    return format.list(parts);
  }

  function changeLine(normalization: MarionImportNormalization, change: MarionImportChange): string {
    return SHOWS_FROM.has(normalization.id)
      ? t("settings.import.change.item", { subject: change.subject, from: change.from, to: change.to })
      : t("settings.import.change.value", {
          subject: change.subject,
          value: normalization.id === "label-from-name" ? change.to : change.from,
        });
  }

  function fileLine(current: MarionImportPreview): string {
    const exported = current.exportedAt ? Date.parse(current.exportedAt) : Number.NaN;
    return Number.isNaN(exported)
      ? t("settings.import.preview.fileNoDate", { file: current.fileName })
      : t("settings.import.preview.file", {
          file: current.fileName,
          date: format.date(exported, { dateStyle: "medium", timeStyle: "short" }),
        });
  }

  return (
    <>
      <SettingsSection title={t("settings.import.title")}>
        <ItemGroup class="settings-modal-card">
          <Item data-settings-row="settings.import.marion.title" class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{t("settings.import.marion.title")}</ItemTitle>
              <ItemDescription>{t("settings.import.marion.description")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button variant="outline" size="sm" type="button" disabled={busy()} onClick={() => void choose()}>
                {t("settings.import.marion.choose")}
              </Button>
            </ItemActions>
          </Item>
          <Item data-settings-row="settings.import.stats.title" class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{t("settings.import.stats.title")}</ItemTitle>
              <ItemDescription>{t("settings.import.stats.description")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={stats.busy}
                onClick={() => void importStats()}
              >
                {t("settings.import.stats.choose")}
              </Button>
            </ItemActions>
          </Item>
        </ItemGroup>
      </SettingsSection>
      <Show when={stats.result}>
        {(done) => (
          <Alert tone={done().source === "database" && !done().downloadFile ? "warning" : "success"} role="status">
            <AlertIcon>
              <CircleCheck aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{statsLine(done())}</AlertDescription>
              <Show when={done().linkedAgents > 0}>
                <AlertDescription>{t("settings.import.stats.linked", { count: done().linkedAgents })}</AlertDescription>
              </Show>
              <Show when={done().source === "database"}>
                <AlertDescription>
                  {done().downloadFile
                    ? t("settings.import.stats.download", { file: done().downloadFile ?? "" })
                    : t("settings.import.stats.downloadFailed")}
                </AlertDescription>
              </Show>
            </AlertContent>
          </Alert>
        )}
      </Show>
      <Show when={stats.error}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{message()}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
      <Show when={preview()}>
        {(current) => (
          <>
            <SettingsSection title={t("settings.import.preview.title")}>
              <ItemGroup class="settings-modal-card">
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{fileLine(current())}</ItemTitle>
                    <ItemDescription>
                      {t("settings.import.preview.totals", {
                        create: current().counts.create,
                        update: current().counts.update,
                        skip: current().counts.skip,
                      })}
                    </ItemDescription>
                    <ItemDescription>
                      {t("settings.import.preview.team", {
                        memories: current().universalMemories,
                        skills: current().universalSkills,
                      })}
                    </ItemDescription>
                    <Show when={current().archivedAgents > 0}>
                      <ItemDescription>
                        {t("settings.import.preview.archived", { count: current().archivedAgents })}
                      </ItemDescription>
                    </Show>
                    <ItemDescription>
                      {t("settings.import.preview.report", { file: current().reportFile })}
                    </ItemDescription>
                  </ItemContent>
                </Item>
                <For each={current().agents}>
                  {(agent) => (
                    <Item class="settings-modal-row">
                      <ItemContent>
                        <ItemTitle>{agent.name}</ItemTitle>
                        <ItemDescription>{agentLine(agent)}</ItemDescription>
                      </ItemContent>
                    </Item>
                  )}
                </For>
              </ItemGroup>
            </SettingsSection>
            <Show when={current().normalizations.length > 0}>
              <SettingsSection
                title={t("settings.import.changes.title")}
                description={t("settings.import.changes.description")}
              >
                <ItemGroup class="settings-modal-card">
                  <For each={current().normalizations}>
                    {(normalization) => (
                      <label for={`marion-import-${normalization.id}`}>
                        <Item class="settings-modal-row">
                          <ItemContent>
                            <ItemTitle>{t(CHANGE_KEYS[normalization.id])}</ItemTitle>
                            <For each={normalization.changes}>
                              {(change) => <ItemDescription>{changeLine(normalization, change)}</ItemDescription>}
                            </For>
                          </ItemContent>
                          <ItemActions>
                            <Checkbox
                              id={`marion-import-${normalization.id}`}
                              checked={chosen().has(normalization.id)}
                              disabled={busy()}
                              onChange={(event) => toggle(normalization.id, event.currentTarget.checked)}
                            />
                          </ItemActions>
                        </Item>
                      </label>
                    )}
                  </For>
                </ItemGroup>
              </SettingsSection>
            </Show>
            <Show when={current().warnings.length > 0}>
              <SettingsSection title={t("settings.import.warnings.title")}>
                <ItemGroup class="settings-modal-card">
                  <For each={current().warnings}>
                    {(warning) => (
                      <Item class="settings-modal-row">
                        <ItemContent>
                          <ItemDescription>{warning}</ItemDescription>
                        </ItemContent>
                      </Item>
                    )}
                  </For>
                </ItemGroup>
              </SettingsSection>
            </Show>
            <SettingsSection title={t("settings.import.ready.title")}>
              <ItemGroup class="settings-modal-card">
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemDescription>{t("settings.import.ready.description")}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy()}
                      onClick={() => void cancel(current())}
                    >
                      {t("settings.import.cancel")}
                    </Button>
                    <Button size="sm" type="button" disabled={busy()} onClick={() => void apply(current())}>
                      {t("settings.import.apply")}
                    </Button>
                  </ItemActions>
                </Item>
              </ItemGroup>
            </SettingsSection>
          </>
        )}
      </Show>
      <Show when={result()}>
        {(done) => (
          <Alert tone={done().status === "done" ? "success" : "danger"} role="status">
            <AlertIcon>
              <Show when={done().status === "done"} fallback={<TriangleAlert aria-hidden="true" />}>
                <CircleCheck aria-hidden="true" />
              </Show>
            </AlertIcon>
            <AlertContent>
              <AlertDescription>
                {done().status === "done"
                  ? t("settings.import.result.done", {
                      create: done().counts.create,
                      update: done().counts.update,
                      skip: done().counts.skip,
                    })
                  : t("settings.import.result.stopped", {
                      failure: done().failure ?? "",
                      create: done().counts.create,
                      update: done().counts.update,
                    })}
              </AlertDescription>
              <AlertDescription>{t("settings.import.result.report", { file: done().reportFile })}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{message()}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
    </>
  );
}
