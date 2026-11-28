import { createEffect, createSignal } from "solid-js";
import { EMPTY_TEAM_PRESENCE } from "../../app-defaults";
import { createSimpleContext } from "../../simple-context";
import { useAuth } from "../account/account-context";
import { teamPort } from "./team-port";

const Presence = createSimpleContext({
  name: "Presence",
  init: () => {
    const { centralAuth } = useAuth();
    const [readerMemberId, setReaderMemberId] = createSignal<string | null>(null);
    const teamPresence = () => EMPTY_TEAM_PRESENCE;
    let generation = 0;

    createEffect(
      () => {
        const state = centralAuth();
        return state.status === "signed_in" ? state.user.id : state.status;
      },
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

    return { teamPresence, readerMemberId };
  },
});

export const PresenceProvider = Presence.provider;
export const usePresence = Presence.use;
