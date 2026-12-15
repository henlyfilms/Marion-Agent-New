import {
  MISSION_LIMITS,
  type Mission,
  type MissionBudget,
  type MissionBudgetKind,
  type MissionCriterionInput,
} from "@marion/contracts/ipc";
import { createSignal, For, Show } from "solid-js";
import { Button } from "../../button";
import { Field, Input, NativeSelect, Textarea } from "../../form";
import { Plus, X } from "../../icons";
import { useText } from "../../text";

export interface MissionDraft {
  objective: string;
  criteria: MissionCriterionInput[];
  deadline: string;
  budget: MissionBudget;
}

export interface MissionEditorProps {
  mission: Mission | null;
  now: number;
  busy?: boolean | undefined;
  error?: string | null | undefined;
  onSave: (draft: MissionDraft) => void;
  onCancel: () => void;
}

const DEFAULT_HOURS = 8;
const DEFAULT_TOKENS = 2_000_000;
const DEFAULT_PERCENT = 20;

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
  const { t } = useText();
  let nextKey = 0;
  const row = (text: string, id?: string): CriterionRow => ({ key: nextKey++, id, text });
  const [objective, setObjective] = createSignal(props.mission?.objective ?? "");
  const [rows, setRows] = createSignal<CriterionRow[]>(
    props.mission ? props.mission.criteria.map((criterion) => row(criterion.text, criterion.id)) : [row("")],
  );
  const [deadline, setDeadline] = createSignal(
    localInputValue(props.mission ? Date.parse(props.mission.deadline) : props.now + DEFAULT_HOURS * 3_600_000),
  );
  const [budgetKind, setBudgetKind] = createSignal<MissionBudgetKind>(props.mission?.budget.kind ?? "tokens");
  const [budgetLimit, setBudgetLimit] = createSignal(
    String(props.mission?.budget.limit ?? (budgetKind() === "tokens" ? DEFAULT_TOKENS : DEFAULT_PERCENT)),
  );
  const [invalid, setInvalid] = createSignal(false);

  const draft = (): MissionDraft | null => {
    const criteria = rows()
      .map((item) => ({ ...(item.id === undefined ? {} : { id: item.id }), text: item.text.trim() }))
      .filter((item) => item.text.length > 0);
    const at = Date.parse(deadline());
    const limit = Number(budgetLimit());
    const kind = budgetKind();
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

  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const value = draft();
    setInvalid(value === null);
    if (value) props.onSave(value);
  };

  return (
    <form class="mission-editor" onSubmit={save} novalidate>
      <h3 class="mission-editor-title">
        {props.mission ? t("mission.editor.editTitle") : t("mission.editor.newTitle")}
      </h3>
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
          <Button type="button" size="sm" variant="ghost" onClick={() => setRows((current) => [...current, row("")])}>
            <Plus aria-hidden="true" />
            {t("mission.editor.addCriterion")}
          </Button>
        </Show>
      </fieldset>
      <div class="mission-editor-row">
        <Field label={t("mission.editor.deadline")} required>
          <Input type="datetime-local" value={deadline()} onValueChange={setDeadline} />
        </Field>
        <Field label={t("mission.editor.budget")} required>
          <NativeSelect
            value={budgetKind()}
            onChange={(event) => {
              const kind: MissionBudgetKind = event.currentTarget.value === "plan-percent" ? "plan-percent" : "tokens";
              setBudgetKind(kind);
              setBudgetLimit(String(kind === "tokens" ? DEFAULT_TOKENS : DEFAULT_PERCENT));
            }}
          >
            <option value="tokens">{t("mission.editor.budgetTokens")}</option>
            <option value="plan-percent">{t("mission.editor.budgetPercent")}</option>
          </NativeSelect>
        </Field>
        <Field label={t("mission.editor.budgetLimit")} required>
          <Input
            type="number"
            inputmode="numeric"
            min={budgetKind() === "tokens" ? MISSION_LIMITS.minTokens : MISSION_LIMITS.minPlanPercent}
            max={budgetKind() === "tokens" ? MISSION_LIMITS.maxTokens : MISSION_LIMITS.maxPlanPercent}
            value={budgetLimit()}
            onValueChange={setBudgetLimit}
          />
        </Field>
      </div>
      <Show when={invalid() || props.error}>
        <p class="mission-error" role="alert">
          {props.error ?? t("mission.editor.invalid")}
        </p>
      </Show>
      <div class="mission-actions">
        <Button type="submit" size="sm" disabled={props.busy}>
          {t("mission.editor.save")}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={props.busy} onClick={() => props.onCancel()}>
          {t("mission.editor.cancel")}
        </Button>
      </div>
    </form>
  );
}
