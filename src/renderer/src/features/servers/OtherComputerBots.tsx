import {
  type AwayCopy,
  type BotMove,
  type BotMoveStep,
  type ClientAgentSummary,
  type ComputerBot,
  type ComputerLinkState,
  decodeComputerBot,
  LOCAL_SERVER_ID,
} from "@marion/contracts/ipc";
import { Button, ChevronRight, Laptop, X } from "@marion/ui";
import { AgentAvatar } from "@marion/ui/features/agents/AgentAvatar";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useBotMove } from "./bot-move";
import { useServerSelection } from "./server-selection";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import "./other-computer-bots.css";

interface ComputerGroup {
  id: string;
  name: string;
  state: ComputerLinkState;
  bots: readonly ComputerBot[];
}

const GROUP_STATE = {
  online: null,
  connecting: "server.computers.state.connecting",
  installing: "server.computers.group.updating",
  offline: "server.computers.group.offline",
  failed: "server.computers.state.failed",
} as const satisfies Record<ComputerLinkState, string | null>;

const MOVE_STEP = {
  waiting: "server.move.step.waiting",
  packing: "server.move.step.packing",
  sending: "server.move.step.sending",
  checking: "server.move.step.checking",
  arriving: "server.move.step.arriving",
  failed: "server.move.step.failed",
  held: "server.move.step.held",
} as const satisfies Record<BotMoveStep, string>;

function MoveRow(props: { move: BotMove }) {
  const { t, errorMessage } = useText();
  const { applyOverview } = useServers();
  const keepHere = async () => {
    try {
      applyOverview(await serversPort().computers.keepBotHere(props.move.agentId));
    } catch (error) {
      actionToast.error(errorMessage(error, t("server.move.keepHereFailed", { name: props.move.name })));
    }
  };
  const { placeName } = useBotMove();
  const words = () => ({ name: props.move.name, place: placeName(props.move.to) });
  return (
    <div class="computer-bots-move" role="status">
      <div class="computer-bots-move-text">
        <span>{t(MOVE_STEP[props.move.step], words())}</span>
        <Show when={props.move.problem}>
          {(problem) => <span class="computer-bots-move-problem">{problem()}</span>}
        </Show>
      </div>
      <Show when={props.move.step === "held"}>
        <Button type="button" variant="outline" size="sm" onClick={() => void keepHere()}>
          {t("server.move.keepHere")}
        </Button>
      </Show>
      <Show when={props.move.step === "failed"}>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("server.move.dismiss", { name: props.move.name })}
          onClick={() =>
            void serversPort()
              .computers.dismissMove(props.move.agentId)
              .then(applyOverview, () => undefined)
          }
        >
          <X aria-hidden="true" />
        </Button>
      </Show>
    </div>
  );
}

function OnlyCopyRow(props: { copy: AwayCopy }) {
  const { t } = useText();
  const { placeName, askRestore, askDeleteCopy } = useBotMove();
  const bot = () => ({ id: props.copy.agentId, name: props.copy.name });
  return (
    <div class="computer-bots-move" role="status">
      <div class="computer-bots-move-text">
        <span>{t("server.move.onlyCopy", { name: props.copy.name, place: placeName(props.copy.computerId) })}</span>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => askRestore(bot(), props.copy.computerId)}>
        {t("server.move.restore")}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("server.move.deleteCopy", { name: props.copy.name })}
        onClick={() => askDeleteCopy(bot(), props.copy.computerId)}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

function avatarOf({ avatarShape, avatarStemColor, ...bot }: ComputerBot) {
  return {
    ...bot,
    ...(avatarShape === null ? {} : { avatarShape }),
    ...(avatarStemColor === null ? {} : { avatarStemColor }),
  };
}

function toBots(agents: readonly ClientAgentSummary[]): ComputerBot[] {
  return agents.map(decodeComputerBot).filter((bot) => bot !== null);
}

function ComputerBots(props: { group: ComputerGroup; onOpen: () => void }) {
  const { t } = useText();
  const { openBotOn } = useServerSelection();
  const { openAway } = useBotMove();
  const away = () => props.group.state === "offline" || props.group.state === "failed";
  const [open, setOpen] = createSignal(true);
  const bodyId = () => `computer-bots-${props.group.id}`;
  const openBot = (bot: ComputerBot) => {
    void openBotOn(props.group.id, bot.id).then((opened) => {
      if (opened) props.onOpen();
    });
  };
  return (
    <section class="computer-bots" aria-label={t("server.computers.groupLabel", { name: props.group.name })}>
      <Button
        type="button"
        variant="ghost"
        class="computer-bots-header"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={bodyId()}
        onClick={() => setOpen(!open())}
      >
        <ChevronRight class="computer-bots-chevron" aria-hidden="true" />
        <span class="computer-bots-name">{t("server.computers.group", { name: props.group.name })}</span>
        <Show when={GROUP_STATE[props.group.state]}>
          {(label) => <span class="computer-bots-state">{t(label())}</span>}
        </Show>
      </Button>
      <Show when={open()}>
        <div id={bodyId()} class="computer-bots-body">
          <For
            each={props.group.bots}
            keyed={({ id }) => id}
            fallback={<p class="computer-bots-empty">{t("server.computers.noBots")}</p>}
          >
            {(bot) => (
              <Button
                type="button"
                variant="ghost"
                class="computer-bots-row"
                aria-label={t("server.computers.openBot", { bot: bot().name, name: props.group.name })}
                onClick={() => (away() ? openAway(bot(), props.group.id) : openBot(bot()))}
              >
                <AgentAvatar agent={avatarOf(bot())} mood="idle" class="computer-bots-avatar" />
                <span class="computer-bots-name">{bot().name}</span>
              </Button>
            )}
          </For>
        </div>
      </Show>
    </section>
  );
}

export function SelectedComputer() {
  const { t } = useText();
  const { computers, activeServerId } = useServers();
  const name = () => computers().computers.find(({ id }) => id === activeServerId())?.name;
  return (
    <Show when={name()}>
      {(shown) => (
        <p class="selected-computer">
          <Laptop aria-hidden="true" />
          <span class="computer-bots-name">{t("server.computers.selected", { name: shown() })}</span>
        </p>
      )}
    </Show>
  );
}

export function OtherComputerBots(props: { onOpen: () => void }) {
  const { t } = useText();
  const { computers, activeServerId } = useServers();
  const [macBots, setMacBots] = createSignal<readonly ComputerBot[]>([]);
  createEffect(
    () => activeServerId() !== LOCAL_SERVER_ID,
    (away) => {
      if (!away) return;
      const read = () =>
        void serversPort()
          .agent.listAgents(LOCAL_SERVER_ID)
          .then(
            (agents) => setMacBots(toBots(agents)),
            () => undefined,
          );
      read();
      return serversPort().agent.onScopedEvent(({ serverId, event }) => {
        if (serverId === LOCAL_SERVER_ID && event.type === "agents-changed") setMacBots(toBots(event.agents));
      });
    },
  );
  const groups = createMemo((): ComputerGroup[] => [
    ...(activeServerId() === LOCAL_SERVER_ID
      ? []
      : [{ id: LOCAL_SERVER_ID, name: t("server.computers.thisMac"), state: "online" as const, bots: macBots() }]),
    ...computers()
      .computers.filter((computer) => computer.id !== activeServerId() && computer.bots.length > 0)
      .map(({ id, name, state, bots }) => ({ id, name, state, bots })),
  ]);
  return (
    <>
      <For each={computers().moves} keyed={({ agentId }) => agentId}>
        {(move) => <MoveRow move={move()} />}
      </For>
      <For each={computers().copies.filter((copy) => copy.only)} keyed={({ agentId }) => agentId}>
        {(copy) => <OnlyCopyRow copy={copy()} />}
      </For>
      <For each={groups()} keyed={({ id }) => id}>
        {(group) => <ComputerBots group={group()} onOpen={props.onOpen} />}
      </For>
    </>
  );
}
