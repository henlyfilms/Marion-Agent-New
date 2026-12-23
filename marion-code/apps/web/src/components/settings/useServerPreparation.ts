import type { ConnectionCatalogEntry } from "@marion-code/client-runtime/connection";
import type { DesktopSshEnvironmentTarget } from "@marion-code/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { getSshBridge, type ServerProgress } from "../../connection/sshBridge";

const LOOK_EVERY_MS = 700;

/** What the Mac does right now to prepare a computer that is being added. */
export function useServerPreparation(target: DesktopSshEnvironmentTarget | null): string | null {
  const gt = useGT();
  const [stage, setStage] = useState<ServerProgress["stage"] | null>(null);
  // oxlint-disable-next-line marion-code/no-unreasoned-state-sync -- asks the Mac how far it is while a computer is being added
  useEffect(() => {
    const look = getSshBridge()?.serverProgress;
    if (target === null || look === undefined) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      timer = setTimeout(() => {
        void look(target)
          .then((progress) => {
            if (!stopped) setStage(progress?.stage ?? null);
          })
          .catch(() => undefined)
          .then(() => {
            if (!stopped) ask();
          });
      }, LOOK_EVERY_MS);
    };
    ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
      setStage(null);
    };
  }, [target]);

  if (target === null) return null;
  if (stage === "copying")
    return gt`Copying Marion Code to that computer. This takes a minute or two.`;
  if (stage === "starting") return gt`Starting Marion Code there…`;
  if (stage === "connecting" || stage === "connected") return gt`Almost done…`;
  return gt`Checking that computer…`;
}

/** What the owner should know about the server on a connected computer, such as an update that waits. */
export function useServerNotice(entry: ConnectionCatalogEntry, connected: boolean): string | null {
  const gt = useGT();
  const [progress, setProgress] = useState<ServerProgress | null>(null);
  const profile = Option.getOrNull(entry.profile);
  const target = profile?._tag === "SshConnectionProfile" ? profile.target : null;
  // oxlint-disable-next-line marion-code/no-unreasoned-state-sync -- asks the Mac once per connection how the server there was prepared
  useEffect(() => {
    const look = getSshBridge()?.serverProgress;
    if (!connected || target === null || look === undefined) return;
    let stopped = false;
    void look(target).then(
      (found) => {
        if (!stopped) setProgress(found);
      },
      () => undefined,
    );
    return () => {
      stopped = true;
      setProgress(null);
    };
  }, [connected, target]);

  if (progress === null) return null;
  if (progress.update === "busy") {
    return gt`An update waits until the chats there are done.`;
  }
  if (progress.update === "failed") {
    return gt`The last update did not start there, so the version before it runs. Your chats are safe.`;
  }
  if (progress.update === "newer") {
    return gt`That computer has a newer version. Update Marion Agent on this Mac.`;
  }
  return progress.staysOn ? null : gt`Chats there stop when nobody is signed in to that computer.`;
}
