import { useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { liveShellEnvironmentIdsAtom } from "~/state/shell";
import {
  deliverWaitingMessages,
  loadWaitingMessages,
  waitingMessagesAtom,
} from "~/state/waitingMessages";

/** Sends the replies that waited for a computer as soon as it answers, whatever page is open. */
export function WaitingMessagesHost() {
  const messages = useAtomValue(waitingMessagesAtom);
  const live = useAtomValue(liveShellEnvironmentIdsAtom);
  useEffect(() => {
    void loadWaitingMessages();
  }, []);
  useEffect(() => {
    for (const environmentId of new Set(messages.map((message) => message.environmentId))) {
      if (live.has(environmentId)) void deliverWaitingMessages(environmentId);
    }
  }, [live, messages]);
  return null;
}
