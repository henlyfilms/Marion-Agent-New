import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { carryMacStepAnswers, decidedMacStepsAtom } from "~/state/macSteps";
import { liveShellEnvironmentIdsAtom } from "~/state/shell";

const LOOK_AGAIN_MS = 2_000;

/** Carries the answers of steps on this Mac to the computers that asked, whatever page is open. */
export function MacStepsHost() {
  const steps = useAtomValue(decidedMacStepsAtom);
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  const waiting =
    steps === null ||
    steps.some(({ answer, environmentId }) => answer === null || live.has(environmentId));
  useEffect(() => {
    if (!waiting) return;
    void carryMacStepAnswers();
    const timer = setInterval(() => void carryMacStepAnswers(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [waiting]);
  return null;
}
