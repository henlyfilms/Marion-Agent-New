import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@marion-code/contracts";
import { useGT } from "gt-react";
import { AppWindowIcon } from "lucide-react";
import { useState } from "react";

import {
  copyExternalSession,
  followExternalSession,
  takeOverExternalSession,
  type ExternalSessionHold,
} from "~/lib/externalSessions";
import { isMarionAgentEmbedded, openLocalThread } from "~/lib/marionAgentHostBridge";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { desktopSessionOfThread } from "./desktopThread.logic";
import { reportDesktopSessionFailure } from "./reportDesktopSessionFailure";
import { TakeOverButton } from "./TakeOverButton";
import { useHostPoll } from "./useHostPoll";

const FOLLOW_EVERY_MS = 2_500;
const NOTHING_TO_FOLLOW_MS = 600_000;
const APP_NAMES = { claude: "Claude", codex: "ChatGPT", antigravity: "Antigravity" } as const;

interface FollowedThread {
  readonly threadId: string;
  readonly hold: ExternalSessionHold;
}

/**
 * Keeps an open thread of a desktop session up to date, and says when another app uses it.
 * The server decides when a reply can start; this only shows it.
 */
export function useDesktopThreadBanner(
  threadRef: ScopedThreadRef | null,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const [busy, setBusy] = useState(false);
  const threadId = threadRef?.threadId ?? null;
  const session =
    threadRef !== null && threadRef.environmentId === localEnvironmentId && isMarionAgentEmbedded()
      ? desktopSessionOfThread(threadRef.threadId)
      : null;
  const followed = useHostPoll<FollowedThread | null>({
    key: session === null ? null : threadId,
    everyMs: session === null ? NOTHING_TO_FOLLOW_MS : FOLLOW_EVERY_MS,
    load: async () => {
      if (session === null || threadId === null) return null;
      const { thread, hold } = await followExternalSession(session.id);
      return thread?.threadId === threadId ? { threadId, hold } : null;
    },
  });
  const hold = followed.data?.threadId === threadId ? followed.data.hold : "free";
  if (session === null || hold === "free") return null;

  const appName = APP_NAMES[session.app];
  const run = async (title: string, action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      reportDesktopSessionFailure(title, failure);
    } finally {
      setBusy(false);
      followed.refresh();
    }
  };
  const makeCopy = () =>
    run(gt`Could not make a copy`, async () => {
      const copy = await copyExternalSession(session.id);
      openLocalThread(copy.workspaceRoot, copy.threadId);
      toastManager.add({
        type: "success",
        title: gt`This is a copy of the chat`,
        description: gt`Replies here do not go to ${{ app: appName }}. A message that waits stays in the first chat.`,
      });
    });
  const takeOver = () =>
    run(gt`Could not take over the chat`, async () => {
      const { hold: after } = await takeOverExternalSession(session.id);
      if (after === "free") return;
      throw new Error(gt`${{ app: appName }} still uses this chat. Close it there and try again.`);
    });
  const title =
    hold === "working"
      ? gt`${{ app: appName }} is working on this chat in another window`
      : hold === "open"
        ? gt`This chat is open in ${{ app: appName }}`
        : gt`Marion Code cannot tell if ${{ app: appName }} uses this chat`;
  const description =
    hold === "working"
      ? gt`Your reply waits and starts when that work is done.`
      : session.app === "codex"
        ? gt`Your reply waits and starts when ChatGPT lets go of the chat. To send it now, quit ChatGPT or make a copy.`
        : gt`Your reply waits and starts when the chat is free.`;
  return {
    id: `desktop-thread:${threadId}`,
    variant: "info",
    icon: <AppWindowIcon />,
    title,
    description,
    actions: (
      <>
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => void makeCopy()}>
          {gt`Make a copy`}
        </Button>
        {session.app === "claude" ? (
          <TakeOverButton appName={appName} disabled={busy} onTakeOver={() => void takeOver()} />
        ) : null}
      </>
    ),
  };
}
