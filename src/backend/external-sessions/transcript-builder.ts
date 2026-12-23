import {
  EXTERNAL_MESSAGE_TEXT_LIMIT,
  EXTERNAL_PLAN_LIMIT,
  EXTERNAL_QUESTION_LIMIT,
  EXTERNAL_STEP_LIMIT,
  EXTERNAL_STEP_TEXT_LIMIT,
  EXTERNAL_STEP_TITLE_LIMIT,
  type ExternalNotice,
  type ExternalPlanItem,
  type ExternalPlanState,
  type ExternalQuestion,
  type ExternalSessionMessage,
  type ExternalSessionStep,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { SourceTranscript } from "./external-session-source";
import { oneLine, textOf } from "./session-files";

const OUTPUT_BUDGET = 400_000;
const DIFF_LINE = /^(?:\+(?!\+\+ )|-(?!-- ))/u;

type NewStep = Pick<ExternalSessionStep, "kind" | "title"> &
  Partial<Omit<ExternalSessionStep, "id" | "kind" | "title">>;
type PlanMessage = Extract<ExternalSessionMessage, { type: "plan" }>;
type RecapMessage = Extract<ExternalSessionMessage, { type: "recap" }>;

interface PlanChange {
  advance?: boolean;
  done?: readonly number[];
  start?: number | null;
}

export class TranscriptBuilder {
  readonly #messages = new Map<string, ExternalSessionMessage>();
  readonly #steps = new Map<string, ExternalSessionStep>();
  #lastId: string | null = null;
  #plan: PlanMessage | null = null;
  #recap: RecapMessage | null = null;
  #turnStartedAt: number | null = null;
  #origin: string | null = null;
  readonly #origins = new Map<string, string>();

  from(origin: string | null): void {
    this.#origin = origin;
  }

  has(id: string): boolean {
    return this.#messages.has(id);
  }

  firstUserText(): string | null {
    for (const message of this.#messages.values()) if (message.type === "user") return message.text;
    return null;
  }

  user(id: string, text: string, images: number, at: number | null): void {
    if (!text && images === 0) return;
    this.#endTurn();
    this.#turnStartedAt = at;
    this.#add({ type: "user", id, text: longText(text), images, at });
  }

  assistant(id: string, text: string, at: number | null): void {
    if (text.trim()) this.#add({ type: "assistant", id, text: longText(text.trim()), at });
  }

  report(id: string, title: string | null, text: string, at: number | null): void {
    if (!title && !text.trim()) return;
    this.#add({ type: "report", id, title: title && stepTitle(title), text: longText(text.trim()), at });
  }

  notice(id: string, notice: ExternalNotice, text: string | null, at: number | null): void {
    this.#add({ type: "notice", id, notice, text: text && shorten(text), at });
  }

  question(id: string, questions: readonly ExternalQuestion[], at: number | null): void {
    const asked = questions.slice(0, EXTERNAL_QUESTION_LIMIT).map(({ question, options, answer }) => ({
      question: shorten(question),
      options: options.slice(0, EXTERNAL_QUESTION_LIMIT).map(shorten),
      answer: answer && shorten(answer),
    }));
    if (asked.length > 0) this.#add({ type: "question", id, questions: asked, at });
  }

  answer(id: string, answers: ReadonlyMap<string, string>): void {
    const asked = this.#messages.get(id);
    if (asked?.type !== "question") return;
    const shown = new Map([...answers].map(([question, answer]) => [shorten(question), answer]));
    for (const entry of asked.questions) {
      const answer = shown.get(entry.question);
      if (answer !== undefined) entry.answer = shorten(answer);
    }
  }

  step(id: string, step: NewStep, at: number | null): void {
    const entry: ExternalSessionStep = {
      id,
      kind: step.kind,
      title: stepTitle(step.title),
      detail: step.detail ? shorten(step.detail) : null,
      output: step.output ? shorten(step.output) : null,
      state: step.state ?? "running",
      added: step.added ?? null,
      removed: step.removed ?? null,
    };
    this.#steps.set(id, entry);
    const last = this.#lastId === null ? null : this.#messages.get(this.#lastId);
    if (last?.type === "steps" && last.steps.length < EXTERNAL_STEP_LIMIT) last.steps.push(entry);
    else this.#add({ type: "steps", id: `steps:${id}`, steps: [entry], at });
  }

  finishStep(id: string, result: Partial<Pick<ExternalSessionStep, "output" | "state" | "added" | "removed">>): void {
    const step = this.#steps.get(id);
    if (!step) return;
    step.state = result.state ?? "done";
    if (result.output && step.output === null) step.output = shorten(result.output);
    if (result.added !== undefined) step.added = result.added;
    if (result.removed !== undefined) step.removed = result.removed;
  }

  plan(id: string, intro: string | null, items: readonly ExternalPlanItem[], at: number | null): void {
    if (items.length === 0) return;
    const planId = this.#plan?.id ?? id;
    this.#mark(planId);
    this.#plan = {
      type: "plan",
      id: planId,
      intro: intro ? shorten(intro) : null,
      items: items.slice(0, EXTERNAL_PLAN_LIMIT).map(({ text, state }) => ({ text: stepTitle(text), state })),
      at,
    };
  }

  changePlan({ advance, done, start }: PlanChange): void {
    const plan = this.#plan ?? this.#lastPlan();
    if (!plan) return;
    this.#messages.delete(plan.id);
    this.#plan = plan;
    const { items } = plan;
    for (const number of done ?? []) mark(items[number - 1], "done");
    if (advance || start) for (const item of items) if (item.state === "active") item.state = "done";
    if (start) mark(items[start - 1], "active");
    else if (advance)
      mark(
        items.find((item) => item.state === "pending"),
        "active",
      );
  }

  recap(id: string, text: string, ask: string | null, at: number | null): void {
    this.#mark(id);
    this.#recap = { type: "recap", id, text: shorten(text), ask: ask && shorten(ask), at };
    for (const item of this.#plan?.items ?? []) if (item.state === "active") item.state = "done";
  }

  finish(limit: number, whole: boolean, working: boolean): SourceTranscript {
    const current = working ? (this.#plan ?? this.#lastPlan()) : null;
    if (!working) for (const step of this.#steps.values()) if (step.state === "running") step.state = "done";
    this.#endTurn();
    const messages = [...this.#messages.values()];
    for (const message of messages) if (message.type === "plan" && message !== current) stopPlan(message);
    const shown = messages.slice(-limit);
    trimOutput(shown);
    return {
      messages: shown,
      earlier: !whole || messages.length > limit,
      turnStartedAt: this.#turnStartedAt,
      origins: Object.fromEntries(shown.flatMap(({ id }) => [[id, this.#origins.get(id)] as const]).filter(isMarked)),
    };
  }

  #mark(id: string): void {
    if (this.#origin !== null && !this.#origins.has(id)) this.#origins.set(id, this.#origin);
  }

  #add(message: ExternalSessionMessage): void {
    this.#mark(message.id);
    this.#messages.delete(message.id);
    this.#messages.set(message.id, message);
    this.#lastId = message.id;
  }

  #lastPlan(): PlanMessage | null {
    for (const message of [...this.#messages.values()].reverse()) if (message.type === "plan") return message;
    return null;
  }

  #endTurn(): void {
    if (this.#plan) this.#add(this.#plan);
    if (this.#recap) this.#add(this.#recap);
    this.#plan = null;
    this.#recap = null;
  }
}

function isMarked(entry: readonly [string, string | undefined]): entry is readonly [string, string] {
  return entry[1] !== undefined;
}

function stopPlan({ items }: PlanMessage): void {
  for (const item of items) if (item.state === "active") item.state = "pending";
}

function mark(item: ExternalPlanItem | undefined, state: ExternalPlanState): void {
  if (item) item.state = state;
}

function trimOutput(messages: readonly ExternalSessionMessage[]): void {
  let left = OUTPUT_BUDGET;
  for (const message of [...messages].reverse()) {
    if (message.type !== "steps") continue;
    for (const step of [...message.steps].reverse()) {
      left -= (step.output?.length ?? 0) + (step.detail?.length ?? 0);
      if (left >= 0) continue;
      step.output = null;
      step.detail = null;
    }
  }
}

function longText(text: string): string {
  return text.slice(0, EXTERNAL_MESSAGE_TEXT_LIMIT);
}

function stepTitle(text: string): string {
  return oneLine(text, EXTERNAL_STEP_TITLE_LIMIT);
}

function shorten(text: string): string {
  if (text.length <= EXTERNAL_STEP_TEXT_LIMIT) return text;
  const part = Math.floor(EXTERNAL_STEP_TEXT_LIMIT / 2) - 2;
  return `${text.slice(0, part)}\n…\n${text.slice(-part)}`;
}

export function planState(status: unknown): ExternalPlanState {
  if (status === "completed" || status === "done") return "done";
  return status === "in_progress" || status === "active" ? "active" : "pending";
}

export function planItems(value: unknown, textKeys: readonly string[]): ExternalPlanItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDynamicRecord).flatMap((item) => {
    const text = textKeys.map((key) => textOf(item[key])).find((found) => found !== null);
    return text ? [{ text, state: planState(item.status) }] : [];
  });
}

export function questionsOf(value: unknown): ExternalQuestion[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isDynamicRecord).flatMap((entry) => {
    const question = textOf(entry.question);
    if (!question) return [];
    const options = Array.isArray(entry.options) ? entry.options : [];
    return [
      {
        question,
        options: options.flatMap((option) =>
          isString(option) ? [option] : isDynamicRecord(option) && isString(option.label) ? [option.label] : [],
        ),
        answer: null,
      },
    ];
  });
}

export function diffCounts(diff: string): { added: number; removed: number } {
  const lines = diff.split("\n").filter((line) => DIFF_LINE.test(line));
  const added = lines.filter((line) => line.startsWith("+")).length;
  return { added, removed: lines.length - added };
}

export function toolLabel(name: string): string {
  const parts = name.replace(/^mcp__/u, "").split("__");
  const words = parts.map((part) => part.replace(/[_-]+/gu, " ").trim()).filter((part) => part.length > 0);
  const label = words.join(": ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}
