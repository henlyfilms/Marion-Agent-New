import {
  MISSION_LIMITS,
  type Mission,
  type MissionBudget,
  type MissionBudgetKind,
  type MissionCriterionInput,
} from "@marion/contracts/ipc";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { Button } from "../../button";
import { Field, Input, Textarea } from "../../form";
import { Play, Plus, X } from "../../icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { useText } from "../../text";
import { RoutineDateField } from "../conversation/RoutineDateField";
import { RoutineTimeField } from "../conversation/RoutineTimeField";

export interface MissionDraft {
  objective: string;
  criteria: MissionCriterionInput[];
  deadline: string;
  budget: MissionBudget;
}

export interface MissionEditorDraft {
  opened: string;
  objective: string;
  criteria: { id: string | undefined; text: string }[];
  deadline: string;
  budgetKind: MissionBudgetKind;
  budgetLimit: string;
}

export interface MissionEditorProps {
  mission: Mission | null;
  kept?: MissionEditorDraft | undefined;
  notice?: string | null | undefined;
  now: number;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  onSave: (draft: MissionDraft, start: boolean) => void;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onDraftChange?: ((draft: MissionEditorDraft | null) => void) | undefined;
  onCancel: () => void;
}

const DEFAULT_HOURS = 8;
const DEFAULT_TOKENS = 2_000_000;
const DEFAULT_PERCENT = 20;
const BUDGET_KINDS: MissionBudgetKind[] = ["tokens", "plan-percent"];

const BUDGET_KIND_LABEL = {
  tokens: "mission.editor.budgetTokens",
  "plan-percent": "mission.editor.budgetPercent",
} as const satisfies Record<MissionBudgetKind, string>;

const BUDGET_HINT = {
  tokens: "mission.editor.budgetTokensHint",
  "plan-percent": "mission.editor.budgetPercentHint",
} as const satisfies Record<MissionBudgetKind, string>;

function parseBudgetLimit(text: string, kind: MissionBudgetKind): number {
  const cleaned = kind === "tokens" ? text.replace(/[^\d]/g, "") : text.replace(/[^\d.,]/g, "").replace(",", ".");
  return cleaned === "" ? Number.NaN : Number(cleaned);
}

function localInputValue(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

interface CriterionRow {
  key: number;
  id: string | undefined;
  text: string;
}

export function MissionEditor(props: MissionEditorProps) {
  const { t, format } = useText();
  let nextKey = 0;
  const row = (text: string, id?: string): CriterionRow => ({ key: nextKey++, id, text });
  const kept = untrack(() => props.kept);
  const [objective, setObjective] = createSignal(kept?.objective ?? props.mission?.objective ?? "");
  const [rows, setRows] = createSignal<CriterionRow[]>(
    (kept?.criteria ?? props.mission?.criteria ?? [{ id: undefined, text: "" }]).map((criterion) =>
      row(criterion.text, criterion.id),
    ),
  );
  const [deadline, setDeadline] = createSignal(
    kept?.deadline ??
      localInputValue(props.mission ? Date.parse(props.mission.deadline) : props.now + DEFAULT_HOURS * 3_600_000),
  );
  const [budgetKind, setBudgetKind] = createSignal<MissionBudgetKind>(
    kept?.budgetKind ?? props.mission?.budget.kind ?? "tokens",
  );
  const shownLimit = (limit: number) => format.number(limit, { maximumFractionDigits: 1 });
  const [budgetLimit, setBudgetLimit] = createSignal(
    kept?.budgetLimit ??
      shownLimit(props.mission?.budget.limit ?? (budgetKind() === "tokens" ? DEFAULT_TOKENS : DEFAULT_PERCENT)),
  );
  const written = () =>
    JSON.stringify([
      objective(),
      rows().flatMap((item) => (item.text.trim() ? [item.text] : [])),
      deadline(),
      budgetKind(),
      parseBudgetLimit(budgetLimit(), budgetKind()),
    ]);
  const opened = kept?.opened ?? untrack(written);
  createEffect(
    () => written() !== opened,
    (dirty) => {
      props.onDirtyChange?.(dirty);
    },
  );
  onCleanup(() => props.onDirtyChange?.(false));
  createEffect(
    (): MissionEditorDraft | null =>
      written() === opened
        ? null
        : {
            opened,
            objective: objective(),
            criteria: rows().map(({ id, text }) => ({ id, text })),
            deadline: deadline(),
            budgetKind: budgetKind(),
            budgetLimit: budgetLimit(),
          },
    (draft) => {
      props.onDraftChange?.(draft);
    },
  );
  const [pendingStart, setPendingStart] = createSignal(false);
  const canStart = () => props.mission === null || props.mission.state === "draft";
  const [invalid, setInvalid] = createSignal(false);

  const draft = (): MissionDraft | null => {
    const criteria = rows()
      .map((item) => ({ ...(item.id === undefined ? {} : { id: item.id }), text: item.text.trim() }))
      .filter((item) => item.text.length > 0);
    const at = Date.parse(deadline());
    const kind = budgetKind();
    const limit = parseBudgetLimit(budgetLimit(), kind);
    const limitValid =
      kind === "tokens"
        ? Number.isInteger(limit) && limit >= MISSION_LIMITS.minTokens && limit <= MISSION_LIMITS.maxTokens
        : limit >= MISSION_LIMITS.minPlanPercent && limit <= MISSION_LIMITS.maxPlanPercent;
    if (objective().trim() === "" || criteria.length === 0 || !Number.isFinite(at) || at <= props.now || !limitValid)
      return null;
    return {
      objective: objective().trim(),
      criteria,
      deadline: new Date(at).toISOString(),
      budget: { kind, limit },
    };
  };

  const save = (start: boolean) => {
    const value = draft();
    setInvalid(value === null);
    setPendingStart(start);
    if (value) props.onSave(value, start && canStart());
  };

  return (
    <form
      class="mission-editor"
      novalidate
      onSubmit={(event) => {
        event.preventDefault();
        save(false);
      }}
    >
      <h3 class="mission-editor-title">
        {props.mission ? t("mission.editor.editTitle") : t("mission.editor.newTitle")}
      </h3>
      <Show when={props.notice}>
        <p class="mission-editor-hint" role="status">
          {props.notice}
        </p>
      </Show>
      <Field label={t("mission.editor.objective")} required>
        <Textarea
          rows={3}
          maxlength={MISSION_LIMITS.objective}
          value={objective()}
          placeholder={t("mission.editor.objectivePlaceholder")}
          onValueChange={setObjective}
        />
      </Field>
      <fieldset class="mission-editor-criteria">
        <legend>{t("mission.editor.criteria")}</legend>
        <p class="mission-editor-hint">{t("mission.editor.criteriaHint")}</p>
        <ol>
          <For each={rows()} keyed={(item) => item.key}>
            {(item, index) => (
              <li class="mission-editor-criterion">
                <Input
                  aria-label={t("mission.editor.criterionLabel", { number: index() + 1 })}
                  placeholder={t("mission.editor.criterionPlaceholder")}
                  maxlength={MISSION_LIMITS.criterion}
                  value={item().text}
                  onValueChange={(text) =>
                    setRows((current) =>
                      current.map((candidate) => (candidate.key === item().key ? { ...candidate, text } : candidate)),
                    )
                  }
                />
                <Show when={rows().length > 1}>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    class="mission-editor-remove"
                    aria-label={t("mission.editor.removeCriterion", { number: index() + 1 })}
                    onClick={() => setRows((current) => current.filter((candidate) => candidate.key !== item().key))}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </Show>
              </li>
            )}
          </For>
        </ol>
        <Show when={rows().length < MISSION_LIMITS.criteria}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            class="mission-editor-add"
            onClick={() => setRows((current) => [...current, row("")])}
          >
            <Plus aria-hidden="true" />
            {t("mission.editor.addCriterion")}
          </Button>
        </Show>
      </fieldset>
      <div class="mission-editor-row">
        <Field label={t("mission.editor.deadline")} required>
          <div class="mission-editor-deadline">
            <RoutineDateField
              value={deadline().slice(0, 10)}
              today={new Date(props.now)}
              onChange={(day) => setDeadline(`${day}T${deadline().slice(11, 16)}`)}
            />
            <RoutineTimeField
              label={t("mission.editor.deadline")}
              value={deadline().slice(11, 16)}
              onChange={(clock) => setDeadline(`${deadline().slice(0, 10)}T${clock}`)}
            />
          </div>
        </Field>
        <Field label={t("mission.editor.budget")} required>
          <Select<MissionBudgetKind>
            options={BUDGET_KINDS}
            value={budgetKind()}
            onChange={(next) => {
              if (!next || next === budgetKind()) return;
              setBudgetKind(next);
              setBudgetLimit(shownLimit(next === "tokens" ? DEFAULT_TOKENS : DEFAULT_PERCENT));
            }}
            itemComponent={(item) => (
              <SelectItem item={item.item}>{t(BUDGET_KIND_LABEL[item.item.rawValue])}</SelectItem>
            )}
          >
            <SelectTrigger class="mission-editor-select" aria-label={t("mission.editor.budget")}>
              <SelectValue<MissionBudgetKind>>{(state) => t(BUDGET_KIND_LABEL[state.selectedOption()])}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
        <Field
          label={t(
            budgetKind() === "tokens" ? "mission.editor.budgetLimitTokens" : "mission.editor.budgetLimitPercent",
          )}
          description={t(BUDGET_HINT[budgetKind()])}
          required
        >
          <Input
            inputmode={budgetKind() === "tokens" ? "numeric" : "decimal"}
            value={budgetLimit()}
            onValueChange={setBudgetLimit}
            onBlur={() => {
              const limit = parseBudgetLimit(budgetLimit(), budgetKind());
              if (Number.isFinite(limit)) setBudgetLimit(shownLimit(limit));
            }}
          />
        </Field>
      </div>
      <Show when={invalid() || props.error}>
        <p class="mission-error" role="alert">
          {props.error ?? t("mission.editor.invalid")}
        </p>
      </Show>
      <Show when={canStart()}>
        <p class="mission-editor-hint">{t("mission.editor.notStartedHint")}</p>
      </Show>
      <div class="mission-actions">
        <Show
          when={canStart()}
          fallback={
            <Button type="submit" size="sm" disabled={props.busy}>
              {t("mission.editor.save")}
            </Button>
          }
        >
          <Button
            type="button"
            size="sm"
            disabled={props.busy}
            aria-busy={props.busy && pendingStart() ? "true" : undefined}
            onClick={() => save(true)}
          >
            <Play aria-hidden="true" />
            {t("mission.editor.startNow")}
          </Button>
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={props.busy}
            aria-busy={props.busy && !pendingStart() ? "true" : undefined}
          >
            {t("mission.editor.saveDraft")}
          </Button>
        </Show>
        <Button type="button" size="sm" variant="ghost" disabled={props.busy} onClick={() => props.onCancel()}>
          {t("mission.editor.cancel")}
        </Button>
      </div>
    </form>
  );
}
