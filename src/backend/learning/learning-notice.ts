import type { ConversationMessage, LearningRegression } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";

const CHANGE_TEXT_LIMIT = 300;

function changeSummary(regression: LearningRegression, redact: (text: string) => string): string {
  const text = redact(regression.afterText ?? regression.beforeText ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > CHANGE_TEXT_LIMIT ? `${text.slice(0, CHANGE_TEXT_LIMIT - 1)}…` : text;
}

export function learningRegressionMessage(
  regression: LearningRegression,
  redact: (text: string) => string,
): ConversationMessage {
  const turnId = `learning-regression-${regression.proposalId}`;
  const params = {
    before: regression.beforeFailures,
    after: regression.afterFailures,
    turns: regression.afterTurns,
    change: changeSummary(regression, redact),
  };
  return {
    id: `${turnId}:notice`,
    turnId,
    author: "system",
    source: "system",
    status: "completed",
    createdAt: new Date().toISOString(),
    text: regression.reverted
      ? sourceText("status.agent.learningReverted", params)
      : sourceText("status.agent.learningRevertFailed", params),
  };
}
