import { createEffect, createSignal } from "solid-js";
import { createSimpleContext } from "../../simple-context";
import { useAuth } from "../account/account-context";
import { teamPort } from "./team-port";

const Presence = createSimpleContext({
  name: "Presence",
  init: () => {
    const { owner } = useAuth();
    const [readerMemberId, setReaderMemberId] = createSignal<string | null>(null);
    let generation = 0;

    createEffect(
      () => owner()?.id ?? null,
      () => {
        const current = ++generation;
        void teamPort()
          .getReaderMemberId()
          .then(
            (memberId) => {
              if (current === generation) setReaderMemberId(memberId);
            },
            () => undefined,
          );
      },
    );

    return { readerMemberId };
  },
});

export const PresenceProvider = Presence.provider;
export const usePresence = Presence.use;
