import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type { AgentInstructionsFile } from "@marion/contracts/ipc";
import { Button, ConfirmDialog, FileText, FolderOpen, IconButton, Textarea } from "@marion/ui";
import { SettingsPanelContent, SettingsPanelHeader } from "@marion/ui/components/SettingsPanel";
import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onCleanup, onSettled, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { InstructionsLimit, instructionsTooLong } from "../agents/InstructionsLimit";
import { breakablePath } from "./AgentSettingsPanel";
import { MarkdownMessageText } from "./MarkdownMessageText";

const LIMIT = INPUT_LIMITS.agentInstructionsFile;

export interface AgentInstructionsFileCalls {
  read: (agentId: string) => Promise<AgentInstructionsFile>;
  save: (agentId: string, text: string, expected: string) => Promise<AgentInstructionsFile>;
  watch: (watcher: (agentId: string, file: AgentInstructionsFile) => void) => () => void;
}

export interface AgentInstructionsCalls extends AgentInstructionsFileCalls {
  openLink: (url: string) => void;
  reveal?: ((agentId: string) => Promise<void>) | undefined;
}

export interface AgentInstructionsDraft {
  text: string;
  base: string;
}

export interface AgentInstructionsDrafts {
  read: (agentId: string) => AgentInstructionsDraft | null;
  write: (agentId: string, draft: AgentInstructionsDraft) => void;
  clear: (agentId: string) => void;
}

export function AgentInstructionsView(props: {
  agentId: string;
  folder?: string | undefined;
  working: boolean;
  calls: AgentInstructionsCalls;
  drafts?: AgentInstructionsDrafts | undefined;
  registerLeaveGuard?: ((guard: (leave: () => void) => void) => () => void) | undefined;
  onBack: () => void;
  onClose: () => void;
}): JSX.Element {
  const { t, errorMessage } = useText();
  const [file, setFile] = createSignal<AgentInstructionsFile | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal(false);
  let shown: string | undefined;
  let request = 0;
  const [pendingLeave, setPendingLeave] = createSignal<(() => void) | null>(null);
  let edited = false;
  let saving = false;
  let leaveAfterSave: (() => void) | null = null;

  function requestLeave(leave: () => void): void {
    if (saving) leaveAfterSave = leave;
    else if (!edited) {
      setEditing(false);
      leave();
    } else setPendingLeave(() => leave);
  }
  const releaseLeaveGuard = untrack(() => props.registerLeaveGuard?.(requestLeave));
  onCleanup(() => {
    leaveAfterSave = null;
    releaseLeaveGuard?.();
  });

  function stopEditing(): void {
    if (shown !== undefined) props.drafts?.clear(shown);
    edited = false;
    setEditing(false);
  }

  function discard(): void {
    const leave = pendingLeave();
    setPendingLeave(null);
    stopEditing();
    leave?.();
  }

  function savingChanged(now: boolean): void {
    saving = now;
    if (now) return;
    const leave = leaveAfterSave;
    leaveAfterSave = null;
    if (leave) requestLeave(leave);
  }

  function show(next: AgentInstructionsFile): void {
    setFile(next);
    setError(null);
    if (shown !== undefined && props.drafts?.read(shown)) setEditing(true);
  }

  async function load(agentId: string): Promise<void> {
    const current = ++request;
    try {
      const next = await props.calls.read(agentId);
      if (current === request && shown === agentId) show(next);
    } catch (failure) {
      if (current === request && shown === agentId)
        setError(errorMessage(failure, t("error.agent.instructionsReadFailed")));
    }
  }

  createEffect(
    () => props.agentId,
    (agentId) => {
      shown = agentId;
      edited = false;
      saving = false;
      leaveAfterSave = null;
      setEditing(false);
      setPendingLeave(null);
      setFile(null);
      setError(null);
      void load(agentId);
    },
  );

  createEffect(
    () => props.working,
    (working, previous) => {
      if (working || previous !== true || shown === undefined || editing()) return;
      void load(shown);
    },
  );

  onSettled(() =>
    props.calls.watch((agentId, next) => {
      if (agentId !== shown) return;
      ++request;
      show(next);
    }),
  );

  function reveal(show: (agentId: string) => Promise<void>): void {
    const agentId = props.agentId;
    show(agentId).catch((failure: unknown) => {
      if (shown === agentId) setError(errorMessage(failure, t("error.agent.instructionsReadFailed")));
    });
  }

  return (
    <div class="agent-memories-view">
      <SettingsPanelHeader
        title={t("agentSettings.instructions")}
        onBack={() => (editing() ? requestLeave(() => undefined) : props.onBack())}
        backLabel={t("agentSettings.backToSettings")}
        onClose={() => requestLeave(() => props.onClose())}
        closeLabel={t("agentSettings.closeDetails")}
      />
      <SettingsPanelContent>
        <div class="agent-memories-page">
          <Show when={file()}>
            {(current) => (
              <Show
                when={editing()}
                fallback={
                  <>
                    <div class="agent-instructions-bar">
                      <FileText class="agent-instructions-bar-icon" aria-hidden="true" />
                      <div class="agent-instructions-bar-file">
                        <span class="agent-instructions-bar-name">{current().fileName}</span>
                        <Show when={props.folder}>
                          {(folder) => (
                            <span class="agent-instructions-bar-folder" title={folder()}>
                              {breakablePath(shortFolder(folder()))}
                            </span>
                          )}
                        </Show>
                      </div>
                      <Show when={props.calls.reveal}>
                        {(show) => (
                          <IconButton
                            label={t("files.action.reveal")}
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => reveal(show())}
                          >
                            <FolderOpen />
                          </IconButton>
                        )}
                      </Show>
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={t("agentSettings.instructionsEdit")}
                        onClick={() => setEditing(true)}
                      >
                        {t("common.edit")}
                      </Button>
                    </div>
                    <Show
                      when={current().text.trim()}
                      fallback={
                        <div class="agent-instructions-empty">
                          <strong>{t("agentSettings.instructionsEmptyTitle")}</strong>
                          <p>{t("agentSettings.instructionsEmptyBody")}</p>
                        </div>
                      }
                    >
                      {(body) => (
                        <div class="agent-instructions-text message-markdown">
                          <MarkdownMessageText
                            imagesAsLinks
                            linkFavicons={false}
                            body={body()}
                            agents={[]}
                            onSelectAgent={() => undefined}
                            onOpenLink={props.calls.openLink}
                          />
                        </div>
                      )}
                    </Show>
                  </>
                }
              >
                <InstructionsEditor
                  agentId={props.agentId}
                  initial={current().text}
                  calls={props.calls}
                  drafts={props.drafts}
                  onEditedChange={(next) => {
                    edited = next;
                  }}
                  onSavingChange={savingChanged}
                  onSaved={(saved, typedMore) => {
                    ++request;
                    show(saved);
                    if (!typedMore) stopEditing();
                  }}
                  onEscape={() => requestLeave(() => undefined)}
                  onCancel={stopEditing}
                />
              </Show>
            )}
          </Show>
          <Show when={error()}>
            {(message) => (
              <p class="ui-field-error" role="alert">
                {message()}
              </p>
            )}
          </Show>
        </div>
      </SettingsPanelContent>
      <ConfirmDialog
        open={pendingLeave() !== null}
        onCancel={() => setPendingLeave(null)}
        onConfirm={discard}
        title={t("routine.settings.discardTitle")}
        description={t("agentSettings.instructionsDiscardDescription")}
        confirmLabel={t("routine.settings.discardConfirm")}
        cancelLabel={t("routine.settings.keepEditing")}
        initialFocus="cancel"
      />
    </div>
  );
}

function InstructionsEditor(props: {
  agentId: string;
  initial: string;
  calls: AgentInstructionsFileCalls;
  drafts?: AgentInstructionsDrafts | undefined;
  onEditedChange: (edited: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSaved: (file: AgentInstructionsFile, typedMore: boolean) => void;
  onEscape: () => void;
  onCancel: () => void;
}): JSX.Element {
  const { t, errorMessage } = useText();
  const { agentId, drafts, initial } = untrack(() => ({
    agentId: props.agentId,
    drafts: props.drafts,
    initial: props.initial,
  }));
  const kept = drafts?.read(agentId) ?? null;
  const [text, setText] = createSignal(kept?.text ?? initial);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(
    kept && kept.base !== initial ? t("agentSettings.instructionsChangedWhileEditing") : null,
  );
  const [restored, setRestored] = createSignal(kept !== null);
  let base = initial;
  let closed = false;
  if (kept) props.onEditedChange(true);

  function change(next: string): void {
    setText(next);
    const edited = next !== base;
    props.onEditedChange(edited);
    if (edited) drafts?.write(agentId, { text: next, base });
    else drafts?.clear(agentId);
  }

  onSettled(() => () => {
    closed = true;
  });

  async function save(): Promise<void> {
    const value = text();
    if (busy() || instructionsTooLong(value, LIMIT)) return;
    setBusy(true);
    setError(null);
    setRestored(false);
    props.onSavingChange(true);
    drafts?.clear(agentId);
    try {
      const saved = await props.calls.save(agentId, value, base);
      const typed = closed ? drafts?.read(agentId)?.text : text();
      const typedMore = typed !== undefined && typed !== value;
      if (typedMore) {
        base = saved.text;
        if (closed) drafts?.write(agentId, { text: typed, base });
        else change(typed);
      }
      if (!closed) props.onSaved(saved, typedMore);
    } catch (failure) {
      if (value !== base && (!closed || !drafts?.read(agentId)))
        drafts?.write(agentId, { text: closed ? value : text(), base });
      if (closed) return;
      const saveError = errorMessage(failure, t("error.agent.instructionsSaveFailed"));
      const current = await props.calls.read(agentId).then(
        (file) => file.text,
        () => null,
      );
      if (closed) return;
      if (current !== null && current !== base) {
        base = current;
        drafts?.write(agentId, { text: text(), base });
        setError(t("agentSettings.instructionsChangedWhileEditing"));
      } else setError(saveError);
    } finally {
      if (!closed) {
        setBusy(false);
        props.onSavingChange(false);
      }
    }
  }

  return (
    <div class="agent-memories-editor">
      <Textarea
        ref={(element) => {
          queueMicrotask(() => element.focus());
        }}
        class="agent-memories-field agent-instructions-field"
        value={text()}
        aria-label={t("agentSettings.instructionsLabel")}
        placeholder={t("agentSettings.instructionsPlaceholder")}
        invalid={instructionsTooLong(text(), LIMIT)}
        onValueChange={change}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onEscape();
          }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void save();
          }
        }}
      />
      <InstructionsLimit text={text()} limit={LIMIT} />
      <Show when={restored() && !error()}>
        <span class="ui-field-description" role="status">
          {t("agentSettings.instructionsNotSavedYet")}
        </span>
      </Show>
      <Show when={error()}>
        {(message) => (
          <span class="ui-field-error" role="alert">
            {message()}
          </span>
        )}
      </Show>
      <div class="agent-memories-editor-actions">
        <Button size="sm" variant="ghost" disabled={busy()} onClick={props.onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" disabled={instructionsTooLong(text(), LIMIT)} loading={busy()} onClick={() => void save()}>
          {t("common.save")}
        </Button>
      </div>
    </div>
  );
}

function shortFolder(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean);
  return parts.length > 3 ? `…/${parts.slice(-3).join("/")}` : path;
}
