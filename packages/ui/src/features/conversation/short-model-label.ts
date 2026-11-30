import { modelLabelOrId } from "@marion/contracts/ipc";

const CLAUDE_MODEL_PREFIX = "Claude ";

export function shortModelLabel(provider: string, model: string): string {
  const label = modelLabelOrId(model);
  return provider === "claude" && label.startsWith(CLAUDE_MODEL_PREFIX)
    ? label.slice(CLAUDE_MODEL_PREFIX.length)
    : label;
}
