import type { ServerSummary } from "@openbot/contracts/ipc";
import { classifyFailure } from "@openbot/telemetry";
import type { ServerActionCallbacks } from "@openbot/ui/features/servers/ServerActionItems";
import { useText } from "@openbot/ui/text";
import { actionToast } from "../../action-toast";
import { useSettings } from "../settings/settings-context";
import { useServerSelection } from "./server-selection";
import { useServerSettings } from "./server-settings";
import { useServers } from "./servers-context";

export function useServerActions() {
  const { t, errorMessage } = useText();
  const { servers } = useServers();
  const { selectServer } = useServerSelection();
  const { openServerSettings } = useServerSettings();
  const { openNotificationLevels } = useSettings();

  function allServers(): ServerSummary[] {
    return servers();
  }

  function selectFailed(error: unknown): void {
    actionToast.error(t("server.select.failedTitle"), {
      description: errorMessage(error, t("server.select.failedDescription")),
      report: { operation: "team", source: "action", cause_code: classifyFailure(error) },
    });
  }

  function select(serverId: string): void {
    void selectServer(serverId).catch(selectFailed);
  }

  const callbacks = {
    onOpenNotificationSettings: openNotificationLevels,
    onOpenSettings: openServerSettings,
  } satisfies ServerActionCallbacks;

  return {
    allServers,
    orderedServers: allServers,
    select,
    callbacks,
  };
}
