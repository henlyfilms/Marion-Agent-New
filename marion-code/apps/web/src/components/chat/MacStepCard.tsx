import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@marion-code/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { CheckIcon, LaptopIcon, MinusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { honestText } from "../../lib/honestText";
import { useEnvironment } from "../../state/environments";
import {
  allowMacStep,
  canAnswerMacSteps,
  decidedMacStepsAtom,
  isSameMacStep,
  refuseMacStep,
  type ShownMacStep,
  stopMacStep,
} from "../../state/macSteps";
import { Button } from "../ui/button";
import { WorkLogRow } from "./WorkLog";

type MacStepItem = Extract<OrchestrationV2TurnItem, { readonly type: "mac_step" }>;

/** Time to see a card that just moved under the pointer. */
const ARM_AFTER_MS = 1_000;

/** The first text that each card showed here. The other computer cannot change it later. */
const firstShown = new Map<string, ShownMacStep>();

function shownStep(environmentId: EnvironmentId, item: MacStepItem): ShownMacStep {
  const key = JSON.stringify([environmentId, item.id]);
  const known = firstShown.get(key);
  if (known !== undefined) return known;
  const step: ShownMacStep = {
    environmentId,
    threadId: item.threadId,
    turnItemId: item.id,
    command: item.command,
    folder: item.folder,
  };
  firstShown.set(key, step);
  return step;
}

function HonestText({ text }: { readonly text: string }) {
  let offset = 0;
  return honestText(text).map((part) => {
    const key = offset;
    offset += part.text.length;
    return part.marker ? (
      <span key={key} className="rounded-sm bg-warning/20 text-warning-foreground">
        {part.text}
      </span>
    ) : (
      part.text
    );
  });
}

function ExactText({ text }: { readonly text: string }) {
  return (
    <code
      dir="ltr"
      className="block min-w-0 rounded-md bg-muted/50 px-2.5 py-2 font-mono text-xs wrap-anywhere whitespace-break-spaces text-foreground [unicode-bidi:bidi-override]"
    >
      <HonestText text={text} />
    </code>
  );
}

const settledLabel = (item: MacStepItem) => {
  if (item.stepStatus === "declined") return msg("Not allowed on the Mac");
  const result = item.stepResult;
  if (item.stepStatus !== "ran" || result === undefined) {
    return msg("The step on the Mac is no longer needed");
  }
  switch (result.outcome) {
    case "finished":
      return result.exitCode === 0
        ? msg("Ran on the Mac")
        : msg("Ran on the Mac and ended with an error");
    case "timed_out":
      return msg("Stopped on the Mac after 10 minutes");
    case "stopped":
      return msg("You stopped this step on the Mac");
    case "not_started":
      return msg("Could not start on the Mac");
    case "unknown":
      return msg("Marion closed during this step on the Mac. Its result is not known.");
  }
};

/** A step that a chat on another computer asks to run on this Mac. */
export function MacStepCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: MacStepItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { environmentId, item } = props;
  const gt = useGT();
  const messages = useMessages();
  if (item.stepStatus === "waiting" && props.visibility === "local") {
    return <OpenMacStep key={item.id} environmentId={environmentId} item={item} />;
  }
  const succeeded = item.stepStatus === "ran" && item.stepResult?.exitCode === 0;
  const Icon = succeeded ? CheckIcon : item.stepStatus === "ran" ? XIcon : MinusIcon;
  return (
    <WorkLogRow
      data-v2-item-type={item.type}
      icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
      label={
        item.stepStatus === "waiting"
          ? gt`Asked for a step on the Mac in another chat`
          : messages(settledLabel(item))
      }
    >
      <div className="ps-7.5 pt-1">
        <ExactText text={item.command} />
      </div>
    </WorkLogRow>
  );
}

function OpenMacStep(props: { readonly environmentId: EnvironmentId; readonly item: MacStepItem }) {
  const { environmentId, item } = props;
  const gt = useGT();
  const step = shownStep(environmentId, item);
  const decided = useAtomValue(decidedMacStepsAtom)?.find((known) => isSameMacStep(known, step));
  const computer = useEnvironment(environmentId)?.label ?? gt`the other computer`;
  const changed = step.command !== item.command || step.folder !== item.folder;
  const canAnswer = canAnswerMacSteps() && item.environmentId === environmentId;
  const answering = useRef(false);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);

  const answer = async (act: (step: ShownMacStep) => Promise<void>) => {
    if (answering.current) return;
    answering.current = true;
    setBusy(true);
    setError(null);
    try {
      await act(step);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message ? cause.message : gt`Could not answer. Try again.`,
      );
    } finally {
      answering.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      data-v2-item-type={item.type}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
        <LaptopIcon className="size-4 shrink-0 text-icon-muted" aria-hidden />
        {decided === undefined
          ? gt`Run this on your Mac?`
          : decided.answer === null
            ? gt`Running on your Mac`
            : gt`Sending the answer to ${{ computer }}`}
      </div>
      <ExactText text={step.command} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs [&_dt]:text-muted-foreground">
        <dt>
          <T>Folder</T>
        </dt>
        <dd
          dir="ltr"
          className="wrap-anywhere whitespace-break-spaces [unicode-bidi:bidi-override]"
        >
          {step.folder === null ? gt`Your home folder` : <HonestText text={step.folder} />}
        </dd>
        <dt>
          <T>The agent says</T>
        </dt>
        <dd className="wrap-anywhere whitespace-break-spaces">
          <HonestText text={item.reason} />
        </dd>
      </dl>
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {!canAnswer ? (
        <p className="text-xs text-muted-foreground">
          <T>Open Marion Agent on your Mac to answer.</T>
        </p>
      ) : decided !== undefined ? (
        decided.answer === null ? (
          <div className="flex justify-end">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void answer(stopMacStep)}
            >
              {gt({ context: "verb, stop a running command" })`Stop`}
            </Button>
          </div>
        ) : null
      ) : (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <p className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">
            {changed
              ? gt`${{ computer }} changed this request after it was shown. It cannot run.`
              : gt`It can do all that you can do on this Mac. What it writes goes to ${{ computer }}.`}
          </p>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => void answer(refuseMacStep)}
          >
            <T>Don’t allow</T>
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={busy || !armed || changed}
            onClick={() => void answer(allowMacStep)}
          >
            <T>Allow once</T>
          </Button>
        </div>
      )}
    </div>
  );
}
