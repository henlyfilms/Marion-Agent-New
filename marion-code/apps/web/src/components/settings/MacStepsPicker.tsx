import { connectionRoutes } from "@marion-code/client-runtime/connection";
import { type EnvironmentId, MacStepsSetting } from "@marion-code/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useId } from "react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import type { EnvironmentPresentation } from "~/state/environments";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const CHOICES = { ask: msg("Ask the Mac or wait"), without: msg("Do without") };

/** A computer that this Mac reaches through SSH and that is not a Mac itself. */
export const offersMacSteps = (
  environment: EnvironmentPresentation,
): environment is EnvironmentPresentation & {
  readonly serverConfig: NonNullable<EnvironmentPresentation["serverConfig"]>;
} =>
  environment.serverConfig !== null &&
  environment.serverConfig.environment.platform.os !== "darwin" &&
  connectionRoutes(environment.entry).some(({ target }) => target._tag === "SshConnectionTarget");

export function MacStepsPicker({
  environmentId,
  value,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: MacStepsSetting;
}) {
  const gt = useGT();
  const messages = useMessages();
  const labelId = useId();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  return (
    <div className="mt-1.5 max-w-md space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span id={labelId}>
          <T>Steps that need this Mac</T>
        </span>
        <Select
          value={value}
          onValueChange={(next) => {
            if (next !== null && next !== value) updateSettings({ macSteps: next });
          }}
        >
          <SelectTrigger size="xs" className="w-auto" aria-labelledby={labelId}>
            <SelectValue>{messages(CHOICES[value])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {MacStepsSetting.literals.map((choice) => (
              <SelectItem key={choice} value={choice}>
                {messages(CHOICES[choice])}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <p className={value === "without" ? "text-warning-foreground" : "text-muted-foreground"}>
        {value === "without"
          ? gt`Chats there cannot use this Mac. Work that needs a Mac stays undone.`
          : gt`You see each command first. Nothing runs until you allow it.`}
      </p>
    </div>
  );
}
