import { EMPTY_GMAIL_STATUS, type GmailConnectInput, type GmailConnectorStatus } from "@marion/contracts/ipc";
import type { GmailConnectorPanelProps } from "@marion/ui/features/settings/GmailConnectorPanel";
import { currentText } from "@marion/ui/text";
import { createSignal, onCleanup, onSettled } from "solid-js";
import { type ConnectorController, createConnectorActions, NO_WATCH } from "./connector-controller";
import { type GmailConnectorPort, gmailConnectorPort } from "./gmail-connector-port";

export type GmailAgents = () => GmailConnectorPanelProps["agents"];

export function createGmailConnector(
  port: () => GmailConnectorPort = gmailConnectorPort,
  agents: GmailAgents = () => [],
): ConnectorController {
  const [status, setStatus] = createSignal<GmailConnectorStatus>(EMPTY_GMAIL_STATUS);
  const [read, setRead] = createSignal(false);
  const [checking, setChecking] = createSignal<readonly string[]>([]);
  const [statusError, setStatusError] = createSignal<string | null>(null);
  const actions = createConnectorActions("connector.gmail.actionFailed");
  let statuses = 0;
  let latest: GmailConnectorStatus = EMPTY_GMAIL_STATUS;
  let accessSaves = 0;
  const show = (next: GmailConnectorStatus) => {
    statuses += 1;
    latest = accessSaves > 0 ? { ...next, agentIds: latest.agentIds } : next;
    setStatus(latest);
    setStatusError(null);
  };

  const unsubscribe = port().onChanged((next) => {
    if (!actions.disposed()) show(next);
  });
  const reload = () => {
    const before = statuses;
    void port()
      .status()
      .then((next) => {
        if (!actions.disposed()) show(next);
      })
      .catch((error: unknown) => {
        if (actions.disposed() || before !== statuses) return;
        const { t, errorMessage } = currentText();
        setStatusError(errorMessage(error, t("connector.readFailed")));
      })
      .finally(() => {
        if (!actions.disposed()) setRead(true);
      });
  };
  onSettled(reload);
  onCleanup(unsubscribe);

  const run = (action: () => Promise<GmailConnectorStatus>) => actions.run(action, { done: show });

  let checks: readonly string[] = [];
  const showChecks = (next: readonly string[]) => {
    checks = next;
    setChecking(next);
  };
  const check = async (accountId: string) => {
    if (checks.includes(accountId)) return;
    showChecks([...checks, accountId]);
    try {
      const next = await port().check({ accountId });
      if (!actions.disposed()) show(next);
    } catch (error) {
      if (!actions.disposed() && latest.accounts.some((account) => account.id === accountId)) actions.report(error);
    }
    if (!actions.disposed()) showChecks(checks.filter((id) => id !== accountId));
  };

  const connect = async (input: GmailConnectInput): Promise<string | null> => {
    try {
      const next = await port().connect(input);
      if (!actions.disposed()) show(next);
      return null;
    } catch (error) {
      const { t, errorMessage } = currentText();
      return errorMessage(error, t("connector.gmail.actionFailed"));
    }
  };

  const setAgentAccess = async (agentId: string, allowed: boolean) => {
    const others = latest.agentIds.filter((id) => id !== agentId);
    const agentIds = allowed ? [...others, agentId] : others;
    latest = { ...latest, agentIds };
    setStatus(latest);
    accessSaves += 1;
    let saved: GmailConnectorStatus | null = null;
    try {
      saved = await port().setAgents({ agentIds });
    } catch (error) {
      if (!actions.disposed()) actions.report(error);
    }
    accessSaves -= 1;
    if (actions.disposed() || accessSaves > 0) return;
    if (saved) show(saved);
    else reload();
  };

  return {
    id: "gmail",
    ready: read,
    available: () => true,
    busy: actions.busy,
    reload,
    watch: NO_WATCH,
    detail: {
      id: "gmail",
      props: {
        get status() {
          return status();
        },
        get agents() {
          return agents();
        },
        get busy() {
          return actions.busy();
        },
        get checking() {
          return checking();
        },
        get statusError() {
          return statusError();
        },
        onRetry: reload,
        onConnect: connect,
        onDisconnect: (accountId) => run(() => port().disconnect({ accountId })),
        onCheck: (accountId) => void check(accountId),
        onAgentAccess: (agentId, allowed) => void setAgentAccess(agentId, allowed),
        onOpenUrl: (url) => void port().openUrl(url).catch(actions.report),
      },
    },
  };
}
