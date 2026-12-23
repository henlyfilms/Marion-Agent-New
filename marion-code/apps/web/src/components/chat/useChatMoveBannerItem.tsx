import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@marion-code/client-runtime/state/shell";
import { useGT } from "gt-react";
import { MonitorUpIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cancelChatMove, chatMovesAtom, watchChatMove } from "~/state/chatMove";
import { Button } from "../ui/button";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/** How a chat's move to another computer goes, with a way to stop it while that is still safe. */
export function useChatMoveBannerItem(
  shell: Pick<EnvironmentThreadShell, "id" | "handoff"> | null | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const [cancelling, setCancelling] = useState<string | null>(null);
  const progress = useAtomValue(chatMovesAtom, (moves) =>
    shell == null ? null : (moves.get(shell.id) ?? null),
  );
  const movingThreadId =
    shell?.handoff?.state === "departing" && progress === null ? shell.id : null;
  useEffect(() => {
    if (movingThreadId !== null) void watchChatMove(movingThreadId);
  }, [movingThreadId]);
  if (progress === null) return null;
  const { moveId, phase, sentBytes, totalBytes } = progress;
  const machine = progress.toLabel;
  const percent = totalBytes === 0 ? 0 : Math.round((sentBytes / totalBytes) * 100);
  const description = progress.waiting
    ? gt`That computer does not answer. Marion keeps trying, and the chat stays safe.`
    : phase === "sending"
      ? gt`Sending the messages and files: ${{ percent }}%`
      : phase === "preparing"
        ? gt`Getting the messages and files ready`
        : phase === "undoing"
          ? gt`The move stopped. The chat opens here again.`
          : gt`Opening the chat there`;
  return {
    id: `chat-move:${progress.threadId}`,
    variant: "info",
    icon: <MonitorUpIcon />,
    title: gt`Moving to ${{ machine }}…`,
    description,
    ...(moveId !== "" && (phase === "preparing" || phase === "sending")
      ? {
          actions: (
            <Button
              size="xs"
              variant="ghost"
              disabled={cancelling === moveId}
              onClick={() => {
                setCancelling(moveId);
                void cancelChatMove(moveId).then(() => setCancelling(null));
              }}
            >
              {gt`Cancel`}
            </Button>
          ),
        }
      : {}),
  };
}
