import { useAtomValue } from "@effect/atom-react";
import { T, useGT, Var } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { chatMoveQuestionAtom, startChatMove } from "~/state/chatMove";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

const SHOWN = 12;
const close = () => appAtomRegistry.set(chatMoveQuestionAtom, null);

/** Asks before a chat moves without everything that belongs to it. */
export function ChatMoveDialogHost() {
  const gt = useGT();
  const question = useAtomValue(chatMoveQuestionAtom);
  if (question === null) return null;
  const { preview, request } = question;
  const machine = preview.toLabel;
  const more = preview.left.length - SHOWN;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              Move this chat to <Var>{machine}</Var>?
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The messages and project files go along. These things stay on this computer and are
              not deleted:
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <ul className="flex flex-col gap-2 text-sm">
            {preview.left.slice(0, SHOWN).map(({ what, why }) => (
              <li key={`${what}:${why}`} className="flex min-w-0 flex-col">
                <span className="wrap-anywhere font-medium">{what}</span>
                <span className="text-muted-foreground text-xs">{why}</span>
              </li>
            ))}
            {more > 0 ? (
              <li className="text-muted-foreground text-xs">{gt`And ${{ more }} more`}</li>
            ) : null}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>
            <T>Cancel</T>
          </Button>
          <Button
            size="sm"
            onClick={() => {
              close();
              void startChatMove(request);
            }}
          >
            <T>Move the chat</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
