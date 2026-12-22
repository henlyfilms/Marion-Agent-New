import type {
  TaskTeachDraft,
  TaskTeachParameter,
  TaskTeachRunReport,
  TaskTeachSaveInput,
  TaskTeachStep,
} from "@marion/contracts/ipc";
import { TASK_TEACH_NAME_CHARACTERS } from "@marion/contracts/ipc";
import { Badge, Button, ConfirmDialog, Dialog, Field, Input, NativeSelect, SwitchField, X } from "@marion/ui";
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { useText } from "../../text";
import {
  isTaskTeachPress,
  taskTeachAskLocked,
  taskTeachAskReason,
  taskTeachStepAsks,
  taskTeachStepText,
  taskTeachWithAsk,
} from "./task-teach-words";

export interface TaskTeachSheetAgent {
  id: string;
  name: string;
}

export type TaskTeachRunState =
  | { phase: "idle" }
  | { phase: "running"; report: TaskTeachRunReport; current: string | null }
  | { phase: "waiting"; report: TaskTeachRunReport }
  | { phase: "done"; report: TaskTeachRunReport }
  | { phase: "failed"; report: TaskTeachRunReport; step: number | null };

export interface TaskTeachSheetProps {
  draft: TaskTeachDraft;
  agents: readonly TaskTeachSheetAgent[];
  saved: { workflowId: string; agentName: string } | null;
  run: TaskTeachRunState;
  repaired: boolean;
  onSave: (input: TaskTeachSaveInput) => Promise<boolean>;
  onRun: (values: Record<string, string>) => Promise<void>;
  onRepair: () => Promise<void>;
  onSendToChat?: ((steps: readonly TaskTeachStep[], parameters: readonly TaskTeachParameter[]) => void) | undefined;
  onClose: () => void;
}

export function TaskTeachSheet(props: TaskTeachSheetProps) {
  const { t } = useText();
  const [name, setName] = createSignal("");
  const start = untrack(() => props.draft);
  const [agentId, setAgentId] = createSignal(start.agentId);
  const [steps, setSteps] = createSignal<readonly TaskTeachStep[]>(start.steps);
  const [parameters, setParameters] = createSignal<readonly TaskTeachParameter[]>(start.parameters);
  const [values, setValues] = createSignal<Record<string, string>>({});
  const [pending, setPending] = createSignal(false);
  const used = createMemo(() => {
    const names = new Set(steps().flatMap((step) => (step.kind === "type" ? [step.parameter] : [])));
    return parameters().filter((parameter) => names.has(parameter.name));
  });
  const runInputs = () => used().filter((parameter) => parameter.type !== "secret");
  const statusOf = (id: string) => {
    const run = props.run;
    return run.phase === "idle" ? undefined : run.report.steps.find((entry) => entry.id === id);
  };
  const current = (id: string) => props.run.phase === "running" && props.run.current === id;
  const hasRepairs = () => props.run.phase !== "idle" && props.run.report.repairs.length > 0;
  const hasGaps = () => steps().some((step) => step.kind === "gap");
  const computerPresses = () =>
    steps().filter((step) => step.surface === "linux" && isTaskTeachPress(step) && step.approval === "unnamed");
  const computerAsks = () => computerPresses().every((step) => taskTeachStepAsks(step, parameters()));
  const setAsk = (id: string, asks: boolean) =>
    setSteps((list) => list.map((step) => (step.id === id ? taskTeachWithAsk(step, asks) : step)));
  const setComputerAsk = (asks: boolean) =>
    setSteps((list) =>
      list.map((step) =>
        step.surface === "linux" && isTaskTeachPress(step) && step.approval === "unnamed"
          ? taskTeachWithAsk(step, asks)
          : step,
      ),
    );
  const askNote = (step: TaskTeachStep) => {
    if (taskTeachAskLocked(step)) return t("browser.teach.review.askAlways");
    const reason = taskTeachAskReason(step);
    if (reason === "submit") return t("browser.teach.review.askSubmit");
    if (reason === "unnamed") return t("browser.teach.review.askUnnamed");
    return "";
  };

  const update = (index: number, change: Partial<TaskTeachParameter>) =>
    setParameters((list) =>
      list.map((parameter, at) => {
        if (at !== index) return parameter;
        const next = { ...parameter, ...change };
        if (next.type !== "secret" && next.example !== "") return next;
        const { example: _example, ...secret } = next;
        return secret;
      }),
    );

  const [discarding, setDiscarding] = createSignal(false);
  const requestClose = () => {
    if (props.saved) props.onClose();
    else setDiscarding(true);
  };

  async function save() {
    if (pending()) return;
    setPending(true);
    try {
      await props.onSave({ name: name().trim(), agentId: agentId(), steps: [...steps()], parameters: used() });
    } finally {
      setPending(false);
    }
  }

  async function run() {
    if (pending()) return;
    setPending(true);
    try {
      await props.onRun(values());
    } finally {
      setPending(false);
    }
  }

  const statusText = () => {
    const run = props.run;
    if (run.phase === "running") return t("browser.teach.run.running");
    if (run.phase === "waiting") return t("browser.teach.run.waiting");
    if (run.phase === "done") return t("browser.teach.run.done");
    if (run.phase === "failed") return t("browser.teach.run.failed", { number: run.step ?? 0 });
    return "";
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && requestClose()}>
      <Dialog.Portal>
        <Dialog.Overlay class="task-teach-backdrop">
          <Dialog.Content
            class="task-teach-sheet"
            as="section"
            onEscapeKeyDown={(event) => {
              if (props.saved) return;
              event.preventDefault();
              setDiscarding(true);
            }}
            onInteractOutside={(event) => {
              if (!props.saved) event.preventDefault();
            }}
          >
            <header class="task-teach-header">
              <div class="task-teach-heading">
                <Dialog.Title class="task-teach-title">
                  {props.saved ? t("browser.teach.run.title") : t("browser.teach.review.title")}
                </Dialog.Title>
                <Dialog.Description class="task-teach-description">
                  {props.saved ? t("browser.teach.run.description") : t("browser.teach.review.description")}
                </Dialog.Description>
              </div>
              <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={requestClose}>
                <X aria-hidden="true" />
              </Button>
            </header>

            <Show when={!props.saved}>
              <div class="task-teach-fields">
                <Field label={t("browser.teach.review.name")}>
                  <Input
                    value={name()}
                    maxlength={TASK_TEACH_NAME_CHARACTERS}
                    onInput={(event) => setName(event.currentTarget.value)}
                  />
                </Field>
                <Field label={t("browser.teach.review.agent")}>
                  <NativeSelect value={agentId()} onChange={(event) => setAgentId(event.currentTarget.value)}>
                    <For each={props.agents}>{(agent) => <option value={agent.id}>{agent.name}</option>}</For>
                  </NativeSelect>
                </Field>
              </div>
            </Show>

            <Show when={props.saved}>
              {(saved) => <p class="task-teach-note">{t("browser.teach.review.saved", { name: saved().agentName })}</p>}
            </Show>

            <section class="task-teach-section">
              <h3 class="task-teach-section-title">{t("browser.teach.review.inputs")}</h3>
              <Show
                when={(props.saved ? runInputs() : used()).length > 0}
                fallback={<p class="task-teach-note">{t("browser.teach.review.noInputs")}</p>}
              >
                <Show
                  when={props.saved}
                  fallback={
                    <For each={parameters()} keyed={false}>
                      {(parameter, index) => (
                        <Show when={used().some((entry) => entry.name === parameter().name)}>
                          <div class="task-teach-input" data-secret={parameter().type === "secret" ? "" : undefined}>
                            <code class="task-teach-input-name">{`{{${parameter().name}}}`}</code>
                            <Input
                              aria-label={t("browser.teach.review.inputLabel", { name: parameter().name })}
                              value={parameter().label}
                              maxlength={60}
                              onInput={(event) => update(index, { label: event.currentTarget.value })}
                            />
                            <Show when={parameter().type !== "secret"}>
                              <Input
                                aria-label={t("browser.teach.review.example", { name: parameter().name })}
                                placeholder={t("browser.teach.review.example", { name: parameter().name })}
                                value={parameter().example ?? ""}
                                maxlength={200}
                                onInput={(event) => {
                                  const example = event.currentTarget.value;
                                  update(index, { example });
                                }}
                              />
                            </Show>
                            <SwitchField
                              class="task-teach-secret"
                              label={t("browser.teach.review.secret")}
                              checked={parameter().type === "secret"}
                              onChange={(secret: boolean) => update(index, { type: secret ? "secret" : "text" })}
                            />
                          </div>
                        </Show>
                      )}
                    </For>
                  }
                >
                  <For each={runInputs()}>
                    {(parameter) => (
                      <Field label={parameter.label}>
                        <Input
                          value={values()[parameter.name] ?? ""}
                          placeholder={parameter.example ?? ""}
                          disabled={props.run.phase === "running"}
                          onInput={(event) => {
                            const value = event.currentTarget.value;
                            setValues((current) => ({ ...current, [parameter.name]: value }));
                          }}
                        />
                      </Field>
                    )}
                  </For>
                </Show>
              </Show>
              <Show when={used().some((parameter) => parameter.type === "secret")}>
                <p class="task-teach-note">{t("browser.teach.review.secretHint")}</p>
              </Show>
            </section>

            <section class="task-teach-section">
              <h3 class="task-teach-section-title">{t("browser.teach.review.steps")}</h3>
              <Show when={!props.saved && computerPresses().length > 0}>
                <div class="task-teach-ask-all">
                  <SwitchField
                    label={t("browser.teach.review.askComputer")}
                    description={t("browser.teach.review.askComputerHint")}
                    checked={computerAsks()}
                    onChange={(asks: boolean) => setComputerAsk(asks)}
                  />
                </div>
              </Show>
              <ol class="task-teach-steps">
                <For each={steps()}>
                  {(step, index) => (
                    <li
                      class="task-teach-step"
                      data-status={statusOf(step.id)?.status}
                      data-current={current(step.id) ? "" : undefined}
                    >
                      <span class="task-teach-step-text">{taskTeachStepText(t, step, index() + 1, parameters())}</span>
                      <Show when={step.kind === "gap"}>
                        <Badge variant="destructive">{t("browser.teach.review.gapStep")}</Badge>
                      </Show>
                      <Show when={(props.saved || !isTaskTeachPress(step)) && taskTeachStepAsks(step, parameters())}>
                        <Badge variant="secondary">{t("browser.teach.step.asks")}</Badge>
                      </Show>
                      <Show when={!props.saved && isTaskTeachPress(step)}>
                        <div class="task-teach-step-ask">
                          <SwitchField
                            label={t("browser.teach.review.askFirst")}
                            description={askNote(step) || undefined}
                            checked={taskTeachStepAsks(step, parameters())}
                            disabled={taskTeachAskLocked(step)}
                            onChange={(asks: boolean) => setAsk(step.id, asks)}
                          />
                        </div>
                      </Show>
                      <Show when={statusOf(step.id)?.status === "done"}>
                        <Badge variant="outline">{t("browser.teach.run.stepDone")}</Badge>
                      </Show>
                      <Show when={statusOf(step.id)?.status === "failed"}>
                        <Badge variant="outline">{t("browser.teach.run.stepFailed")}</Badge>
                      </Show>
                      <Show when={statusOf(step.id)?.status === "fallback"}>
                        <Badge variant="outline">{t("browser.teach.run.fallback")}</Badge>
                      </Show>
                      <Show when={statusOf(step.id)?.status === "skipped"}>
                        <Badge variant="outline">{t("browser.teach.run.skipped")}</Badge>
                      </Show>
                      <Show when={!props.saved}>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("browser.teach.review.deleteStep", { number: index() + 1 })}
                          title={t("browser.teach.review.deleteStep", { number: index() + 1 })}
                          onClick={() => setSteps((list) => list.filter((entry) => entry.id !== step.id))}
                        >
                          <X aria-hidden="true" />
                        </Button>
                      </Show>
                    </li>
                  )}
                </For>
              </ol>
            </section>

            <Show when={!props.saved && hasGaps()}>
              <p class="task-teach-status" role="alert" data-phase="failed">
                {t("browser.teach.review.gapNote")}
              </p>
            </Show>

            <Show when={statusText()}>
              <p class="task-teach-status" role="status" data-phase={props.run.phase}>
                {statusText()}
              </p>
            </Show>

            <footer class="task-teach-actions">
              <Show
                when={props.saved}
                fallback={
                  <>
                    <Show when={props.onSendToChat}>
                      {(send) => (
                        <Button
                          variant="ghost"
                          disabled={pending() || steps().length === 0}
                          onClick={() => send()(steps(), used())}
                        >
                          {t("browser.teach.review.sendToChat")}
                        </Button>
                      )}
                    </Show>
                    <Button
                      loading={pending()}
                      disabled={!name().trim() || steps().length === 0 || !agentId() || hasGaps()}
                      onClick={() => void save()}
                    >
                      {t("browser.teach.review.save")}
                    </Button>
                  </>
                }
              >
                <Show when={hasRepairs() && !props.repaired}>
                  <Button variant="ghost" disabled={pending()} onClick={() => void props.onRepair()}>
                    {t("browser.teach.run.repair")}
                  </Button>
                </Show>
                <Show when={props.repaired}>
                  <span class="task-teach-note">{t("browser.teach.run.repaired")}</span>
                </Show>
                <Button
                  loading={pending() || props.run.phase === "running"}
                  disabled={runInputs().some((parameter) => !values()[parameter.name] && !parameter.example)}
                  onClick={() => void run()}
                >
                  {t("browser.teach.run.start")}
                </Button>
              </Show>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
      <ConfirmDialog
        open={discarding() && !props.saved}
        onCancel={() => setDiscarding(false)}
        onConfirm={props.onClose}
        title={t("browser.teach.review.discardTitle")}
        description={t("browser.teach.review.discardDescription")}
        confirmLabel={t("browser.teach.discard")}
        cancelLabel={t("browser.teach.review.keep")}
        initialFocus="cancel"
      />
    </Dialog.Root>
  );
}
