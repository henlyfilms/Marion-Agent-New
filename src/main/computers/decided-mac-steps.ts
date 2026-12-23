import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  decodeMacStepAnswer,
  decodeMacStepRequest,
  isMacStepId,
  type MacStepAnswer,
  type MacStepRequest,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { runCauseEffect } from "../../backend/effect-boundary";
import { isMissingFileError } from "../../backend/file-errors";
import { type RunningMacStep, startMacStep } from "./mac-step-process";

const logger = createMarionLogger("mac-steps");

export const MAC_STEPS_FOLDER = "mac-steps";

export interface DecidedMacStep {
  computerId: string;
  request: MacStepRequest;
  answer: MacStepAnswer | null;
  reported: boolean;
}

const UNKNOWN: MacStepAnswer = {
  type: "ran",
  result: { outcome: "unknown", exitCode: null, output: "", outputCut: false },
};

function decodeDecided(value: unknown, id: string): DecidedMacStep | null {
  if (!isDynamicRecord(value) || value.version !== 1 || typeof value.computerId !== "string") return null;
  const request = decodeMacStepRequest(value.request);
  const answer = value.answer === null ? UNKNOWN : decodeMacStepAnswer(value.answer);
  if (request?.id !== id || answer === null || typeof value.reported !== "boolean") return null;
  return { computerId: value.computerId, request, answer, reported: value.reported };
}

function withoutOutput(answer: MacStepAnswer): MacStepAnswer {
  if (answer.type === "declined" || answer.result.output === "") return answer;
  return { type: "ran", result: { ...answer.result, output: "", outputCut: true } };
}

export class DecidedMacSteps {
  readonly #folder: string;
  readonly #changed: (computerId: string) => void;
  readonly #start: typeof startMacStep;
  readonly #steps = new Map<string, DecidedMacStep | null>();
  readonly #running = new Map<string, RunningMacStep>();
  #loaded = false;
  #closing = false;

  constructor(folder: string, changed: (computerId: string) => void, start: typeof startMacStep = startMacStep) {
    this.#folder = folder;
    this.#changed = changed;
    this.#start = start;
  }

  async load(): Promise<void> {
    const names = await readdir(this.#folder).catch((error: unknown) => {
      if (isMissingFileError(error)) return [];
      throw error;
    });
    for (const name of names) {
      const id = basename(name, ".json");
      if (name === `${id}.json` && isMacStepId(id)) this.#steps.set(id, await this.#read(id));
    }
    this.#loaded = true;
  }

  isDecided(id: string): boolean {
    return this.#steps.has(id);
  }

  answerTo(id: string, computerId: string): MacStepAnswer | null {
    const step = this.#steps.get(id);
    if (step === null) return UNKNOWN;
    return step?.computerId === computerId ? step.answer : null;
  }

  unreported(computerId: string): DecidedMacStep[] {
    return [...this.#steps.values()].filter(
      (step): step is DecidedMacStep => step !== null && step.computerId === computerId && !step.reported,
    );
  }

  async decide(computerId: string, request: MacStepRequest, allow: boolean): Promise<void> {
    if (!this.#loaded || this.#closing) throw new Error(sourceText("error.connector.macStepNotSaved"));
    const { id } = request;
    if (this.#steps.has(id)) throw new Error(sourceText("error.connector.macStepClosed"));
    const step: DecidedMacStep = {
      computerId,
      request,
      answer: allow ? null : { type: "declined" },
      reported: false,
    };
    this.#steps.set(id, step);
    try {
      await this.#write(step);
    } catch (error) {
      this.#steps.delete(id);
      logger.warn("A decision about a step on this Mac could not be saved.", toLogValue(error));
      throw new Error(sourceText("error.connector.macStepNotSaved"));
    }
    if (allow && !this.#closing) this.#run(step);
  }

  stop(id: string): void {
    this.#running.get(id)?.stop();
  }

  stopFor(computerId: string): void {
    for (const id of this.#running.keys()) if (this.#steps.get(id)?.computerId === computerId) this.stop(id);
  }

  async reported(id: string): Promise<void> {
    const step = this.#steps.get(id);
    if (!step?.answer || step.reported) return;
    const next = { ...step, answer: withoutOutput(step.answer), reported: true };
    await this.#write(next);
    this.#steps.set(id, next);
  }

  async dispose(): Promise<void> {
    this.#closing = true;
    const running = [...this.#running.values()];
    for (const step of running) step.stop();
    await Promise.all(running.map((step) => step.ended));
  }

  #run(step: DecidedMacStep): void {
    const { id } = step.request;
    const running = this.#start(step.request);
    this.#running.set(id, running);
    void running.ended
      .then((result) => (this.#closing ? undefined : this.#ended(step, { type: "ran", result })))
      .catch((error: unknown) => {
        logger.warn("The result of a step on this Mac was lost.", toLogValue(error));
        return this.#ended(step, UNKNOWN);
      })
      .finally(() => this.#running.delete(id));
  }

  async #ended(step: DecidedMacStep, answer: MacStepAnswer): Promise<void> {
    const next = { ...step, answer };
    await this.#write(next).catch((error: unknown) =>
      logger.warn("The result of a step on this Mac could not be saved.", toLogValue(error)),
    );
    this.#steps.set(step.request.id, next);
    this.#changed(step.computerId);
  }

  async #read(id: string): Promise<DecidedMacStep | null> {
    try {
      return decodeDecided(JSON.parse(await readFile(this.#path(id), "utf8")), id);
    } catch {
      logger.warn("A decision about a step on this Mac cannot be read.", { id });
      return null;
    }
  }

  #write(step: DecidedMacStep): Promise<void> {
    return runCauseEffect(
      writeJsonFileAtomically(this.#path(step.request.id), { version: 1, ...step }, { createDirectory: true }),
    );
  }

  #path(id: string): string {
    return join(this.#folder, `${id}.json`);
  }
}
