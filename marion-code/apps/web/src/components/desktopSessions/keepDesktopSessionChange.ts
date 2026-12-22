import type { ScopedThreadRef } from "@marion-code/contracts";
import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { externalSessionList } from "~/lib/externalSessionList";
import { EXTERNAL_TITLE_LIMIT, type ExternalSessionUpdate } from "~/lib/externalSessions";
import { isMarionAgentEmbedded } from "~/lib/marionAgentHostBridge";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { desktopSessionOfThread } from "./desktopThread.logic";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";

export function keepDesktopSessionChange(
  thread: ScopedThreadRef,
  change: Omit<ExternalSessionUpdate, "id">,
): void {
  const session = desktopSessionOfThread(thread.threadId);
  if (session === null || !isMarionAgentEmbedded()) return;
  if (thread.environmentId !== appAtomRegistry.get(localEnvironmentIdAtom)) return;
  const title = change.title?.slice(0, EXTERNAL_TITLE_LIMIT);
  externalSessionList
    .update({ id: session.id, ...change, ...(title === undefined ? {} : { title }) })
    .catch((failure: unknown) =>
      reportDesktopSessionFailure(m(msg("Could not save the change of this session")), failure),
    );
}
