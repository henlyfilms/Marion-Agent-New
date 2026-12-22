import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export function TakeOverButton({
  appName,
  disabled,
  onTakeOver,
}: {
  readonly appName: string;
  readonly disabled: boolean;
  readonly onTakeOver: () => void;
}) {
  const gt = useGT();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" disabled={disabled} onClick={() => setAsking(true)}>
        {gt`Take over`}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Take over this chat?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This stops the work that <Var>{appName}</Var> does in this chat now. What it wrote
                until now stays. Then your reply starts here.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>{gt`Cancel`}</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setAsking(false);
                onTakeOver();
              }}
            >
              {gt`Take over`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
