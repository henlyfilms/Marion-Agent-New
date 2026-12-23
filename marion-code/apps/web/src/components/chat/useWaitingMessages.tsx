import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@marion-code/client-runtime/errors";
import type { EnvironmentId, MessageId, ThreadId, WaitingMessage } from "@marion-code/contracts";
import { part as gtPart, plural, useGT, useMessages } from "gt-react";
import { ClockIcon } from "lucide-react";

import {
  type ComposerThreadTarget,
  hydrateImagesFromPersisted,
  useComposerDraftStore,
} from "~/composerDraftStore";
import {
  retryWaitingMessage,
  sendingWaitingMessagesAtom,
  takeWaitingMessage,
  waitingMessagesAtom,
} from "~/state/waitingMessages";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

const NONE: ReadonlyArray<WaitingMessage> = [];

/** What waits in this chat and is not in it yet. */
export function useWaitingMessages(
  threadId: ThreadId,
  arrived: ReadonlySet<MessageId>,
): ReadonlyArray<WaitingMessage> {
  const messages = useAtomValue(waitingMessagesAtom);
  const waiting = messages.filter(
    (message) => message.threadId === threadId && !arrived.has(message.messageId),
  );
  return waiting.length === 0 ? NONE : waiting;
}

/** Only the words and pictures can go back into the composer; other context cannot. */
const canEdit = ({ context }: WaitingMessage) =>
  (context?.records ?? []).every((record) => record.kind === "image");

function restore(target: ComposerThreadTarget, message: WaitingMessage) {
  const drafts = useComposerDraftStore.getState();
  const prompt = drafts.getComposerDraft(target)?.prompt ?? "";
  drafts.setPrompt(
    target,
    prompt.trim() === "" ? message.draftText : `${prompt}\n\n${message.draftText}`,
  );
  drafts.addImages(
    target,
    hydrateImagesFromPersisted(
      message.attachments.map(({ id, name, mimeType, sizeBytes, dataUrl, source }, index) => ({
        id: id ?? `${message.messageId}-${index}`,
        name,
        mimeType,
        sizeBytes,
        dataUrl,
        ...(source === undefined ? {} : { source }),
      })),
    ),
  );
}

/** Says that replies wait for a computer, or why one was refused, and lets the owner act on it. */
export function useWaitingMessagesBannerItem(input: {
  readonly waiting: ReadonlyArray<WaitingMessage>;
  readonly environmentId: EnvironmentId;
  readonly label: string | null;
  readonly draftTarget: ComposerThreadTarget;
}): ComposerBannerStackItem | null {
  const gt = useGT();
  const messages = useMessages();
  const sending = useAtomValue(sendingWaitingMessagesAtom);
  const { waiting, environmentId, draftTarget } = input;
  const refused = waiting.find((message) => message.refusal !== null);
  const shown = refused ?? waiting.at(-1);
  if (shown === undefined) return null;
  const machine = input.label ?? gt`the other computer`;
  const act = (action: Promise<unknown>) =>
    void action.catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`That did not work`,
          description: thrownErrorMessage(error, messages) ?? undefined,
        }),
      );
    });
  const take = (edit: boolean) =>
    act(
      takeWaitingMessage(shown.messageId).then((message) => {
        if (message !== null && edit) restore(draftTarget, message);
      }),
    );
  const canTake = !sending.includes(shown.messageId) && (refused !== undefined || !shown.tried);
  return {
    id: `waiting-messages:${shown.threadId}`,
    variant: refused === undefined ? "info" : "error",
    icon: <ClockIcon />,
    title:
      refused === undefined
        ? gt`${plural(
            { count: waiting.length },
            {
              one: gtPart`${{ count: waiting.length }} message waits for ${{ machine }}`,
              other: gtPart`${{ count: waiting.length }} messages wait for ${{ machine }}`,
            },
          )}`
        : gt`${{ machine }} did not take your message`,
    description:
      refused === undefined
        ? waiting.length === 1
          ? gt`Marion sends it by itself when that computer answers.`
          : gt`Marion sends them by itself when that computer answers.`
        : (refused.refusal ?? undefined),
    actions: canTake ? (
      <>
        {refused === undefined ? null : (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => act(retryWaitingMessage(refused.messageId, environmentId))}
          >
            {gt`Send again`}
          </Button>
        )}
        {canEdit(shown) ? (
          <Button size="xs" variant="ghost" onClick={() => take(true)}>
            {waiting.length > 1 && refused === undefined ? gt`Edit last` : gt`Edit`}
          </Button>
        ) : null}
        <Button size="xs" variant="ghost" onClick={() => take(false)}>
          {waiting.length > 1 && refused === undefined ? gt`Delete last` : gt`Delete`}
        </Button>
      </>
    ) : undefined,
  };
}
