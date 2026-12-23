import {
  runAtomCommand,
  squashAtomCommandFailure,
} from "@marion-code/client-runtime/state/runtime";
import {
  type DecidedMacStep,
  type MacStepAnswerInput,
  type MacStepDecision,
  type MacStepRef,
  MacStepRequestError,
} from "@marion-code/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { getSshBridge } from "../connection/sshBridge";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { liveShellEnvironmentIdsAtom } from "./shell";

/** The exact text of a card. This is what the owner allows, and all that can run. */
export type ShownMacStep = Omit<MacStepDecision, "allow">;

/** Steps that run on this Mac, or whose answer has not arrived yet. Null until they are read. */
export const decidedMacStepsAtom = Atom.make<ReadonlyArray<DecidedMacStep> | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mac-steps"),
);

const bridge = () => getSshBridge()?.macSteps;
const read = () => appAtomRegistry.get(decidedMacStepsAtom);
const isRequestError = Schema.is(MacStepRequestError);

export const isSameMacStep = (left: MacStepRef, right: MacStepRef) =>
  left.environmentId === right.environmentId && left.turnItemId === right.turnItemId;

/** Marion Agent on the Mac can answer. A phone or another browser cannot. */
export const canAnswerMacSteps = () => bridge() !== undefined;

const replace = (ref: MacStepRef, step: DecidedMacStep | null) =>
  appAtomRegistry.set(decidedMacStepsAtom, [
    ...(read() ?? []).filter((known) => !isSameMacStep(known, ref)),
    ...(step === null ? [] : [step]),
  ]);

async function tell(
  { environmentId, threadId, turnItemId }: Omit<ShownMacStep, "command" | "folder">,
  answer: MacStepAnswerInput["answer"],
): Promise<"told" | "closed"> {
  const result = await runAtomCommand(
    appAtomRegistry,
    serverEnvironment.answerMacStep,
    { environmentId, input: { threadId, turnItemId, answer } },
    { reportFailure: false },
  );
  if (result._tag === "Success") return "told";
  const error = squashAtomCommandFailure(result);
  if (isRequestError(error) && error.reason === "closed") return "closed";
  throw error;
}

const telling = new Set<string>();

async function deliver(step: DecidedMacStep): Promise<void> {
  const steps = bridge();
  const key = JSON.stringify([step.environmentId, step.turnItemId]);
  if (steps === undefined || step.answer === null || telling.has(key)) return;
  telling.add(key);
  try {
    await tell(step, step.answer);
    await steps.reported(step);
    replace(step, null);
  } catch {
    return;
  } finally {
    telling.delete(key);
  }
}

/** Reads what this Mac ran and sends each answer to the computer of its chat, once it is there. */
export async function carryMacStepAnswers(): Promise<void> {
  const steps = bridge();
  if (steps === undefined) return;
  const before = read();
  const listed = await steps.list().catch(() => null);
  if (listed === null || read() !== before) return;
  appAtomRegistry.set(decidedMacStepsAtom, listed);
  const live = appAtomRegistry.get(liveShellEnvironmentIdsAtom);
  await Promise.all(listed.filter((step) => live.has(step.environmentId)).map(deliver));
}

/** Runs the shown text on this Mac, if its chat still asks for it. */
export async function allowMacStep(step: ShownMacStep): Promise<void> {
  const steps = bridge();
  if (steps === undefined) throw new Error(m(msg("Open Marion Agent on your Mac to answer.")));
  if ((await tell(step, { type: "confirm" })) === "closed") {
    throw new Error(m(msg("The chat no longer asks for this step. Nothing ran.")));
  }
  replace(step, await steps.decide({ ...step, allow: true }));
}

/** Kept on this Mac first, so that this step can never run here later. */
export async function refuseMacStep(step: ShownMacStep): Promise<void> {
  const steps = bridge();
  if (steps === undefined) throw new Error(m(msg("Open Marion Agent on your Mac to answer.")));
  const decided = await steps.decide({ ...step, allow: false });
  replace(step, decided);
  void deliver(decided);
}

export async function stopMacStep(step: MacStepRef): Promise<void> {
  await bridge()?.stop(step);
}
