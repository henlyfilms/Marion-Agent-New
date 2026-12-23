import {
  type AnswerMacStepInput,
  type MacStep,
  type MacStepRequest,
  type MacStepsSetting,
  sameMacStepText,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { DecidedMacSteps } from "./decided-mac-steps";
import type { RemoteMacStepAsks } from "./mac-step-channel";
import type { startMacStep } from "./mac-step-process";

const logger = createMarionLogger("mac-steps");

export interface MacStepPlace {
  id: string;
  name: string;
  setting: MacStepsSetting;
  asks: RemoteMacStepAsks;
  online: () => boolean;
}

interface OpenMacStep {
  request: MacStepRequest;
  changed: boolean;
}

export interface MacStepsOptions {
  folder: string;
  changed: () => void;
  place: (computerId: string) => MacStepPlace | null;
  start?: typeof startMacStep;
}

export class MacSteps {
  readonly #options: MacStepsOptions;
  readonly #decided: DecidedMacSteps;
  readonly #open = new Map<string, Map<string, OpenMacStep>>();
  readonly #refreshing = new Map<string, { again: boolean }>();

  constructor(options: MacStepsOptions) {
    this.#options = options;
    this.#decided = new DecidedMacSteps(
      options.folder,
      (computerId) => {
        options.changed();
        this.refresh(computerId);
      },
      options.start,
    );
  }

  load(): Promise<void> {
    return this.#decided.load();
  }

  dispose(): Promise<void> {
    return this.#decided.dispose();
  }

  steps({ id: computerId, name: computerName }: Pick<MacStepPlace, "id" | "name">): MacStep[] {
    const running = this.#decided
      .unreported(computerId)
      .filter((step) => step.answer === null)
      .map(({ request }): MacStep => ({ ...request, computerId, computerName, state: "running" }));
    const open = [...(this.#open.get(computerId)?.values() ?? [])].map(
      ({ request, changed }): MacStep => ({
        ...request,
        computerId,
        computerName,
        state: changed ? "changed" : "open",
      }),
    );
    return [...running, ...open];
  }

  refresh(computerId: string): void {
    const current = this.#refreshing.get(computerId);
    if (current) {
      current.again = true;
      return;
    }
    const work = { again: false };
    this.#refreshing.set(computerId, work);
    void this.#refreshUntilDone(computerId, work).finally(() => this.#refreshing.delete(computerId));
  }

  async answer({ computerId, id, command, folder, allow }: AnswerMacStepInput): Promise<void> {
    const place = this.#options.place(computerId);
    const step = this.#open.get(computerId)?.get(id);
    if (!place || !step) throw new Error(sourceText("error.connector.macStepClosed"));
    const { request } = step;
    if (allow) {
      if (step.changed || !sameMacStepText(request, { command, folder }))
        throw new Error(sourceText("error.connector.macStepChanged"));
      if (!place.online()) throw new Error(sourceText("error.connector.computerOffline", { name: place.name }));
      const confirmed = await place.asks.confirm(id);
      if (!confirmed) {
        this.#forget(computerId, id);
        throw new Error(sourceText("error.connector.macStepClosed"));
      }
      if (!sameMacStepText(request, confirmed)) {
        step.changed = true;
        this.#options.changed();
        throw new Error(sourceText("error.connector.macStepChanged"));
      }
    }
    await this.#decided.decide(computerId, request, allow);
    this.#forget(computerId, id);
    this.refresh(computerId);
  }

  stop(id: string): void {
    this.#decided.stop(id);
  }

  forgetComputer(computerId: string): void {
    this.#open.delete(computerId);
    this.#decided.stopFor(computerId);
  }

  #forget(computerId: string, id: string): void {
    this.#open.get(computerId)?.delete(id);
    this.#options.changed();
  }

  async #refreshUntilDone(computerId: string, work: { again: boolean }): Promise<void> {
    do {
      work.again = false;
      const place = this.#options.place(computerId);
      if (!place?.online()) return;
      try {
        await this.#refresh(place);
      } catch (error) {
        logger.warn("The steps that another computer asks for could not be read.", toLogValue(error));
      }
    } while (work.again);
  }

  async #refresh(place: MacStepPlace): Promise<void> {
    await place.asks.useSetting(place.setting);
    for (const { request, answer } of this.#decided.unreported(place.id)) {
      if (answer === null) continue;
      await place.asks.answer(request.id, answer);
      await this.#decided.reported(request.id);
    }
    const known = this.#open.get(place.id);
    const open = new Map<string, OpenMacStep>();
    for (const request of await place.asks.list()) {
      const answer = this.#decided.answerTo(request.id, place.id);
      if (answer) {
        await place.asks.answer(request.id, answer);
        await this.#decided.reported(request.id);
      }
      if (this.#decided.isDecided(request.id)) continue;
      const shown = known?.get(request.id);
      open.set(
        request.id,
        shown
          ? { request: shown.request, changed: shown.changed || !sameMacStepText(shown.request, request) }
          : { request, changed: false },
      );
    }
    if (this.#options.place(place.id) === null) return;
    for (const id of open.keys()) if (this.#decided.isDecided(id)) open.delete(id);
    this.#open.set(place.id, open);
    this.#options.changed();
  }
}
