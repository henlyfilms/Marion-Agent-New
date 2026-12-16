import type { MachineMetrics, MarionDesktopApi } from "@marion/contracts/ipc";
import { UsageMachineMeter } from "@marion/ui/features/usage/UsageMachineMeter";
import { createMemo, createSignal, Show, untrack } from "solid-js";
import { createUsageRefreshPoll } from "../account/usage-refresh-poll";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";

const MACHINE_REFRESH_MS = 5_000;
const MACHINE_REFRESH_CHECK_MS = 1_000;

type MachinePort = Pick<MarionDesktopApi["storage"], "getMachineMetrics" | "getDisk">;

function machinePort(): MachinePort {
  return window.marion.storage;
}

interface MachineReading {
  serverId: string;
  metrics: MachineMetrics;
}

let lastReading: MachineReading | null = null;

export function UsageMachine(props: { serverId: string }) {
  const { servers } = useServers();
  const { openServerSettings } = useServerSettings();
  const server = createMemo(() => servers().find((candidate) => candidate.id === props.serverId));
  const target = createMemo(() => server()?.id ?? null);
  const [reading, setReading] = createSignal<MachineReading | null>(lastReading);
  const keep = (next: MachineReading | null) => {
    lastReading = next;
    setReading(next);
  };
  let pending: string | null = null;

  function refresh(serverId: string): void {
    if (pending === serverId) return;
    pending = serverId;
    machinePort()
      .getMachineMetrics(serverId)
      .finally(() => {
        if (pending === serverId) pending = null;
      })
      .then(
        (metrics) => {
          if (untrack(target) === serverId) keep(metrics ? { serverId, metrics } : null);
        },
        () => {
          if (untrack(target) === serverId) keep(null);
        },
      );
  }
  createUsageRefreshPoll({
    target,
    refresh,
    refreshAtStart: true,
    refreshMs: MACHINE_REFRESH_MS,
    checkMs: MACHINE_REFRESH_CHECK_MS,
  });

  const shown = () => {
    const current = reading();
    return current && current.serverId === target() ? current : null;
  };

  return (
    <Show when={shown()}>
      {(current) => (
        <UsageMachineMeter
          metrics={current().metrics}
          onOpenStorage={() => openServerSettings(current().serverId, null, "storage")}
        />
      )}
    </Show>
  );
}
