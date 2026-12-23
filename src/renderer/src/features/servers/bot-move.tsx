import { type BotMovePlan, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { Button, Check, ChevronRight, ConfirmDialog, ContextMenu, Laptop, Textarea } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { actionToast } from "../../action-toast";
import { createSimpleContext } from "../../simple-context";
import { useServerSelection } from "./server-selection";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import { WaitingMessages } from "./WaitingMessages";
import "./bot-move.css";

interface MoveQuestion {
  kind: "move" | "restore" | "away" | "delete-copy";
  agentId: string;
  name: string;
  from: string;
  to: string;
  plan: BotMovePlan | null;
}

interface BotPlace {
  id: string;
  name: string;
  online: boolean;
}

const BotMove = createSimpleContext({
  name: "Bot move",
  init: () => {
    const { activeServerId, computers, applyOverview } = useServers();
    const { openBotOn } = useServerSelection();
    const { t, errorMessage } = useText();
    const [question, setQuestion] = createSignal<MoveQuestion | null>(null);
    const places = createMemo((): BotPlace[] => [
      { id: LOCAL_SERVER_ID, name: t("server.computers.thisMac"), online: true },
      ...computers().computers.map(({ id, name, state }) => ({ id, name, online: state === "online" })),
    ]);
    const placeName = (id: string) =>
      id === LOCAL_SERVER_ID
        ? t("server.computers.thisMacInText")
        : (places().find((place) => place.id === id)?.name ?? id);

    async function askMove(bot: { id: string; name: string }, from: string, to: string): Promise<void> {
      const asked: MoveQuestion = { kind: "move", agentId: bot.id, name: bot.name, from, to, plan: null };
      setQuestion(asked);
      try {
        const plan = await serversPort().computers.planMove({ agentId: bot.id, to });
        setQuestion((current) => (current === asked ? { ...asked, plan } : current));
      } catch (error) {
        setQuestion((current) => (current === asked ? null : current));
        actionToast.error(errorMessage(error, t("server.move.failed", { name: bot.name })));
      }
    }

    function askRestore(bot: { id: string; name: string }, from: string): void {
      setQuestion({ kind: "restore", agentId: bot.id, name: bot.name, from, to: LOCAL_SERVER_ID, plan: null });
    }

    function askDeleteCopy(bot: { id: string; name: string }, from: string): void {
      setQuestion({ kind: "delete-copy", agentId: bot.id, name: bot.name, from, to: LOCAL_SERVER_ID, plan: null });
    }

    async function deleteCopy(): Promise<void> {
      const asked = question();
      if (!asked) return;
      setQuestion(null);
      try {
        applyOverview(await serversPort().computers.deleteCopy(asked.agentId));
      } catch (error) {
        actionToast.error(errorMessage(error, t("server.move.deleteCopyFailed")));
      }
    }

    function openAway(bot: { id: string; name: string }, from: string): void {
      setQuestion({ kind: "away", agentId: bot.id, name: bot.name, from, to: LOCAL_SERVER_ID, plan: null });
    }

    async function leaveMessage(text: string): Promise<void> {
      const asked = question();
      if (!asked || text.trim() === "") return;
      try {
        await serversPort().agent.sendMessage(
          { agentId: asked.agentId, text: text.trim(), clientMessageId: crypto.randomUUID() },
          asked.from,
        );
        setQuestion(null);
        actionToast.success(t("server.move.away.saved", { name: asked.name, place: placeName(asked.from) }));
      } catch (error) {
        actionToast.error(errorMessage(error, t("server.move.away.failed")));
      }
    }

    async function confirm(): Promise<void> {
      const asked = question();
      if (!asked) return;
      setQuestion(null);
      const { computers: port } = serversPort();
      try {
        applyOverview(
          await (asked.kind === "restore"
            ? port.restoreBot(asked.agentId)
            : port.moveBot({ agentId: asked.agentId, to: asked.to })),
        );
        actionToast.success(t("server.move.done", { name: asked.name, place: placeName(asked.to) }));
        if (activeServerId() === asked.from) await openBotOn(asked.to, asked.agentId);
      } catch (error) {
        actionToast.error(errorMessage(error, t("server.move.failed", { name: asked.name })));
      }
    }

    return {
      question,
      setQuestion,
      places,
      placeName,
      askMove,
      askRestore,
      askDeleteCopy,
      deleteCopy,
      openAway,
      leaveMessage,
      confirm,
    };
  },
});

export const BotMoveProvider = BotMove.provider;
export const useBotMove = BotMove.use;

export function RunsOnMenu(props: { bot: { id: string; name: string } }) {
  const { t } = useText();
  const { activeServerId, computers } = useServers();
  const { places, askMove } = useBotMove();
  const moving = () => computers().moves.some((move) => move.agentId === props.bot.id && move.step !== "failed");
  const choices = createMemo(() =>
    places().filter(
      ({ id }) => activeServerId() === LOCAL_SERVER_ID || id === LOCAL_SERVER_ID || id === activeServerId(),
    ),
  );
  return (
    <Show when={computers().computers.length > 0}>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger>
          <Laptop class="agent-context-icon size-4" aria-hidden="true" />
          <span>{t("server.move.runsOn")}</span>
          <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
        </ContextMenu.SubTrigger>
        <ContextMenu.Portal>
          <ContextMenu.SubContent
            class="ui-action-menu agent-context-menu agent-context-submenu"
            aria-label={t("server.move.runsOn")}
          >
            <For each={choices()}>
              {(place) => {
                const here = () => place.id === activeServerId();
                return (
                  <ContextMenu.Item
                    disabled={!here() && (!place.online || moving())}
                    onSelectAfterClose={() => {
                      if (!here()) void askMove(props.bot, activeServerId(), place.id);
                    }}
                  >
                    <Show when={here()} fallback={<Laptop class="agent-context-icon size-4" aria-hidden="true" />}>
                      <Check class="agent-context-icon size-4" aria-hidden="true" />
                    </Show>
                    <span>{place.online ? place.name : t("server.move.placeOffline", { name: place.name })}</span>
                  </ContextMenu.Item>
                );
              }}
            </For>
          </ContextMenu.SubContent>
        </ContextMenu.Portal>
      </ContextMenu.Sub>
    </Show>
  );
}

function StaysBehind(props: { question: MoveQuestion; plan: BotMovePlan }) {
  const { t, format } = useText();
  const { placeName } = useBotMove();
  const from = () => placeName(props.question.from);
  const lines = () => {
    const { channels, workflows, routines, folders, providerReady } = props.plan;
    const names = (values: readonly string[]) => format.list(values);
    return [
      ...(providerReady ? [] : [t("server.move.plan.signIn", { place: placeName(props.question.to) })]),
      ...(channels.length > 0 ? [t("server.move.plan.channels", { names: names(channels) })] : []),
      ...(workflows.length > 0 ? [t("server.move.plan.workflows", { names: names(workflows) })] : []),
      ...(routines.length > 0 ? [t("server.move.plan.routines", { names: names(routines) })] : []),
      ...(folders.length > 0 ? [t("server.move.plan.folders", { place: from(), names: names(folders) })] : []),
      t("server.move.plan.sites", { place: from() }),
      t("server.move.plan.others", { place: from() }),
    ];
  };
  return (
    <ul class="bot-move-plan">
      <For each={lines()}>{(line) => <li>{line}</li>}</For>
    </ul>
  );
}

function AwayDialog(props: { question: MoveQuestion }) {
  const { t, format } = useText();
  const { computers } = useServers();
  const { setQuestion, placeName, askRestore, leaveMessage } = useBotMove();
  const [text, setText] = createSignal("");
  const place = () => placeName(props.question.from);
  const waiting = () =>
    computers()
      .computers.flatMap((computer) => computer.waiting)
      .filter((message) => message.agentId === props.question.agentId);
  const copied = () => computers().copies.find((entry) => entry.agentId === props.question.agentId)?.syncedAt;
  return (
    <ConfirmDialog
      open
      tone="default"
      icon={<Laptop />}
      title={t("server.move.away.title", { place: place() })}
      description={t("server.move.away.description", { name: props.question.name, place: place() })}
      confirmLabel={t("server.move.away.send")}
      initialFocus="field"
      onCancel={() => setQuestion(null)}
      onConfirm={() => leaveMessage(text())}
    >
      <div class="bot-away">
        <Textarea
          rows={3}
          value={text()}
          aria-label={t("server.move.away.field", { name: props.question.name })}
          placeholder={t("server.move.away.field", { name: props.question.name })}
          onInput={(event) => setText(event.currentTarget.value)}
        />
        <WaitingMessages messages={waiting()} />
        <Show when={copied()}>
          {(syncedAt) => (
            <div class="bot-away-restore">
              <span>
                {t("server.move.away.copy", {
                  time: format.date(new Date(syncedAt()), { dateStyle: "medium", timeStyle: "short" }),
                })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  askRestore({ id: props.question.agentId, name: props.question.name }, props.question.from)
                }
              >
                {t("server.move.away.restore")}
              </Button>
            </div>
          )}
        </Show>
      </div>
    </ConfirmDialog>
  );
}

function DeleteCopyDialog(props: { question: MoveQuestion }) {
  const { t, format } = useText();
  const { computers } = useServers();
  const { setQuestion, placeName, deleteCopy } = useBotMove();
  const time = () => {
    const copy = computers().copies.find((entry) => entry.agentId === props.question.agentId);
    return copy ? format.date(new Date(copy.syncedAt), { dateStyle: "medium", timeStyle: "short" }) : "";
  };
  const words = () => ({ name: props.question.name, place: placeName(props.question.from), time: time() });
  return (
    <ConfirmDialog
      open
      title={t("server.move.deleteCopyTitle", words())}
      description={t("server.move.deleteCopyDescription", words())}
      confirmLabel={t("server.move.deleteCopyConfirm")}
      onCancel={() => setQuestion(null)}
      onConfirm={() => void deleteCopy()}
    />
  );
}

export function BotMoveDialog() {
  const { question } = useBotMove();
  const asked = (kind: MoveQuestion["kind"]) => {
    const current = question();
    return current?.kind === kind ? current : undefined;
  };
  return (
    <Switch fallback={<MoveQuestionDialog />}>
      <Match when={asked("away")}>{(away) => <AwayDialog question={away()} />}</Match>
      <Match when={asked("delete-copy")}>{(copy) => <DeleteCopyDialog question={copy()} />}</Match>
    </Switch>
  );
}

function MoveQuestionDialog() {
  const { t, format } = useText();
  const { computers } = useServers();
  const { question, setQuestion, placeName, confirm } = useBotMove();
  const copy = () => computers().copies.find((entry) => entry.agentId === question()?.agentId);
  const restoring = () => question()?.kind === "restore";
  const words = () => {
    const asked = question();
    return { name: asked?.name ?? "", from: placeName(asked?.from ?? ""), place: placeName(asked?.to ?? "") };
  };
  const copyTime = () => {
    const synced = copy()?.syncedAt;
    return synced === undefined ? "" : format.date(new Date(synced), { dateStyle: "medium", timeStyle: "short" });
  };
  return (
    <ConfirmDialog
      open={question() !== null}
      tone="default"
      icon={<Laptop />}
      title={t(restoring() ? "server.move.restoreTitle" : "server.move.title", words())}
      description={
        restoring()
          ? t(copy()?.only ? "server.move.restoreOnlyDescription" : "server.move.restoreDescription", {
              ...words(),
              time: copyTime(),
            })
          : t("server.move.description", words())
      }
      confirmLabel={t(restoring() ? "server.move.restore" : "server.move.confirm")}
      pendingLabel={t("server.move.checking")}
      pending={!restoring() && question()?.plan === null}
      dismissWhilePending
      onCancel={() => setQuestion(null)}
      onConfirm={() => void confirm()}
    >
      <Show when={question()?.plan && question()}>
        {(asked) => <Show when={asked().plan}>{(plan) => <StaysBehind question={asked()} plan={plan()} />}</Show>}
      </Show>
    </ConfirmDialog>
  );
}
