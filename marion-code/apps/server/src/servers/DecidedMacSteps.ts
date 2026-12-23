// @effect-diagnostics nodeBuiltinImport:off
import {
  type DecidedMacStep,
  type MacStepDecision,
  type MacStepRef,
  type MacStepResult,
  StoredMacStep,
} from "@marion-code/contracts";
import { writeFileStringAtomically } from "@marion-code/shared/atomicWrite";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as NodeCrypto from "node:crypto";

import * as ServerConfig from "../config.ts";
import { MacStepTimeLimit, runMacStep } from "./macStepProcess.ts";

export class DecidedMacStepsError extends Schema.TaggedError<DecidedMacStepsError>()(
  "DecidedMacStepsError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Marion could not save your answer on this Mac. Nothing new was started.";
  }
}

/**
 * The owner's decisions about steps that chats on other computers asked for. Each one is a file,
 * written before anything runs, and it stays. So a step runs once at most, also after a crash.
 */
export class DecidedMacSteps extends Context.Service<
  DecidedMacSteps,
  {
    /** Decides a step once. A step that is decided already comes back as it is. */
    readonly decide: (
      decision: MacStepDecision,
    ) => Effect.Effect<DecidedMacStep, DecidedMacStepsError>;
    /** What runs, and the answers that the other computer does not have yet. */
    readonly list: Effect.Effect<ReadonlyArray<DecidedMacStep>, DecidedMacStepsError>;
    readonly stop: (ref: MacStepRef) => Effect.Effect<void>;
    /** The other computer has the answer, so the output need not stay here. */
    readonly reported: (ref: MacStepRef) => Effect.Effect<void, DecidedMacStepsError>;
  }
>()("marion-code/servers/DecidedMacSteps") {}

const Stored = Schema.fromJsonString(StoredMacStep);
const decodeStored = Schema.decodeUnknownEffect(Stored);
const encodeStored = Schema.encodeEffect(Stored);
const toError = (cause: unknown) => new DecidedMacStepsError({ cause });

const UNKNOWN: MacStepResult = {
  outcome: "unknown",
  exitCode: null,
  output: "",
  outputCut: false,
};

const keyOf = ({ environmentId, turnItemId }: MacStepRef) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([environmentId, turnItemId]))
    .digest("hex");

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const context = Context.make(FileSystem.FileSystem, fileSystem).pipe(
    Context.add(Path.Path, path),
    Context.add(HostProcess.Platform, yield* HostProcess.Platform),
  );
  const outside = Context.make(HostProcess.Environment, yield* HostProcess.Environment).pipe(
    Context.add(HostProcess.HomeDirectory, yield* HostProcess.HomeDirectory),
    Context.add(MacStepTimeLimit, yield* MacStepTimeLimit),
  );
  const scope = yield* Effect.scope;
  const lock = Semaphore.makeUnsafe(1);
  const running = new Map<string, Deferred.Deferred<void>>();
  const folder = path.join(config.stateDir, "mac-steps");
  const fileOf = (key: string) => path.join(folder, `${key}.json`);

  const write = (key: string, stored: StoredMacStep) =>
    Effect.flatMap(encodeStored(stored), (contents) =>
      writeFileStringAtomically({ filePath: fileOf(key), contents }),
    ).pipe(Effect.provideContext(context));
  const read = (key: string) =>
    Effect.flatMap(fileSystem.readFileString(fileOf(key)), decodeStored);
  /** Nothing here runs it any more, and it left no result. */
  const settled = (key: string, { step }: StoredMacStep): DecidedMacStep =>
    step.answer === null && !running.has(key)
      ? { ...step, answer: { type: "ran", result: UNKNOWN } }
      : step;

  const run = (key: string, step: DecidedMacStep, stop: Deferred.Deferred<void>) =>
    runMacStep(step, stop).pipe(
      Effect.provideContext(outside),
      Effect.flatMap((result) =>
        lock.withPermit(
          write(key, { step: { ...step, answer: { type: "ran", result } }, reported: false }),
        ),
      ),
      Effect.catchCause((cause) => Effect.logWarning("mac-steps.result-lost", { cause })),
      Effect.ensuring(Effect.sync(() => running.delete(key))),
    );

  return DecidedMacSteps.of({
    decide: Effect.fn("DecidedMacSteps.decide")(
      function* ({ allow, ...asked }) {
        const key = keyOf(asked);
        if (yield* fileSystem.exists(fileOf(key))) return settled(key, yield* read(key));
        const step: DecidedMacStep = { ...asked, answer: allow ? null : { type: "declined" } };
        yield* write(key, { step, reported: false });
        if (allow) {
          const stop = Deferred.makeUnsafe<void>();
          running.set(key, stop);
          yield* Effect.forkIn(Effect.interruptible(run(key, step, stop)), scope);
        }
        return step;
      },
      Effect.uninterruptible,
      lock.withPermit,
      Effect.mapError(toError),
    ),
    list: Effect.gen(function* () {
      if (!(yield* fileSystem.exists(folder))) return [];
      const names = (yield* fileSystem.readDirectory(folder)).filter((name) =>
        name.endsWith(".json"),
      );
      const steps = yield* Effect.forEach(names, (name) => {
        const key = path.basename(name, ".json");
        return read(key).pipe(
          Effect.map((stored) => (stored.reported ? [] : [settled(key, stored)])),
          Effect.catch((cause) =>
            Effect.logWarning("mac-steps.unreadable", { name, cause: String(cause) }).pipe(
              Effect.as([]),
            ),
          ),
        );
      });
      return steps.flat();
    }).pipe(lock.withPermit, Effect.mapError(toError)),
    stop: Effect.fn("DecidedMacSteps.stop")(function* (ref) {
      const stop = running.get(keyOf(ref));
      if (stop !== undefined) yield* Deferred.succeed(stop, undefined);
    }),
    reported: Effect.fn("DecidedMacSteps.reported")(
      function* (ref) {
        const key = keyOf(ref);
        const step = settled(key, yield* read(key));
        if (step.answer === null) return;
        const answer =
          step.answer.type === "ran" && step.answer.result.output !== ""
            ? { ...step.answer, result: { ...step.answer.result, output: "", outputCut: true } }
            : step.answer;
        yield* write(key, { step: { ...step, answer }, reported: true });
      },
      lock.withPermit,
      Effect.mapError(toError),
    ),
  });
});

export const layer = Layer.effect(DecidedMacSteps, make);
