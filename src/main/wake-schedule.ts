import { execFile } from "node:child_process";
import type { RoutineWakeStatus } from "@marion/contracts/ipc";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Schema } from "effect";

const logger = createMarionLogger("wake-schedule");
const READ_TIMEOUT_MS = 5_000;
const WAKE_EARLY_MS = 5 * 60_000;
const WAKE_EARLIEST_MS = 60 * 60_000;
const DAY_MINUTES = 24 * 60;

export interface RepeatingWake {
  minute: number;
  days: "every day" | "weekdays only" | "weekends only";
}

export class WakeScheduleReadFailed extends Schema.TaggedError<WakeScheduleReadFailed>()("WakeScheduleReadFailed", {
  cause: Schema.Defect(),
}) {}

export interface WakeScheduleReader {
  repeatingWakes(): Effect.Effect<RepeatingWake[], WakeScheduleReadFailed>;
}

const REPEATING_WAKE =
  /^\s*(?:wakepoweron|wakeorpoweron|wake) at (\d{1,2}):(\d{2})\s?(AM|PM) (every day|weekdays only|weekends only)\s*$/iu;

export function parseRepeatingWakes(report: string): RepeatingWake[] {
  return report.split("\n").flatMap((line) => {
    const match = REPEATING_WAKE.exec(line);
    if (!match) return [];
    const hour = (Number(match[1]) % 12) + (match[3]?.toUpperCase() === "PM" ? 12 : 0);
    const days = match[4]?.toLowerCase();
    if (days !== "every day" && days !== "weekdays only" && days !== "weekends only") return [];
    return [{ minute: hour * 60 + Number(match[2]), days }];
  });
}

export function macWakeScheduleReader(): WakeScheduleReader {
  return {
    repeatingWakes: () =>
      Effect.tryPromise({
        try: () =>
          new Promise<string>((resolve, reject) => {
            execFile(
              "/usr/bin/pmset",
              ["-g", "sched"],
              { encoding: "utf8", timeout: READ_TIMEOUT_MS },
              (error, stdout) => (error ? reject(error) : resolve(stdout)),
            );
          }),
        catch: (cause) => new WakeScheduleReadFailed({ cause }),
      }).pipe(Effect.map(parseRepeatingWakes)),
  };
}

function covers(wake: RepeatingWake, run: Date): boolean {
  const before = (run.getHours() * 60 + run.getMinutes() - wake.minute + DAY_MINUTES) % DAY_MINUTES;
  if (before * 60_000 > WAKE_EARLIEST_MS) return false;
  if (wake.days === "every day") return true;
  const weekend = [0, 6].includes(new Date(run.getTime() - before * 60_000).getDay());
  return weekend === (wake.days === "weekends only");
}

function wakeCommand(run: Date): string {
  const wake = new Date(run.getTime() - WAKE_EARLY_MS);
  const part = (value: number) => String(value).padStart(2, "0");
  return `sudo pmset repeat wakeorpoweron MTWRFSU ${part(wake.getHours())}:${part(wake.getMinutes())}:00`;
}

export interface RoutineWakePlannerOptions {
  reader: WakeScheduleReader;
  nextNightRun(): Date | null;
  onBattery(): boolean;
}

export class RoutineWakePlanner {
  readonly #options: RoutineWakePlannerOptions;

  constructor(options: RoutineWakePlannerOptions) {
    this.#options = options;
  }

  readonly status = Effect.fn("RoutineWakePlanner.status")(function* (
    this: RoutineWakePlanner,
  ): Effect.fn.Return<RoutineWakeStatus> {
    const run = this.#options.nextNightRun();
    if (!run) return { state: "no-routine" };
    const runAt = run.toISOString();
    if (this.#options.onBattery()) return { state: "on-battery", runAt };
    const wakes = yield* this.#options.reader.repeatingWakes().pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          logger.warn("Could not read the wake times of this Mac.", toLogValue(failure.cause));
          return [];
        }),
      ),
    );
    if (wakes.some((wake) => covers(wake, run))) return { state: "ready", runAt };
    return { state: "needs-command", runAt, command: wakeCommand(run) };
  }).bind(this);
}
