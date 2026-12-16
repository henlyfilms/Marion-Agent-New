import type { GeminiBatchKeyStatus, GeminiReserveSetting, MarionDesktopApi } from "@marion/contracts/ipc";
import type { ProviderGeminiBatchKey, ProviderGeminiReserve } from "@marion/ui/features/settings/GeminiQuotaSections";
import { useText } from "@marion/ui/text";
import { createHostSetting } from "./host-setting-state";

type HostGeminiQuotaCalls = Pick<
  MarionDesktopApi["hostAdmin"],
  "getGeminiReserve" | "setGeminiReserve" | "getGeminiBatchKey" | "setGeminiBatchKey"
>;

export interface HostGeminiQuotaOptions {
  calls?: HostGeminiQuotaCalls;
}

export interface ProviderGeminiQuotaSource extends HostGeminiQuotaOptions {
  serverId: string;
  batchKey: boolean;
}

export function createProviderGeminiQuota(
  source: () => ProviderGeminiQuotaSource | undefined,
  status: () => unknown,
): {
  reserve: () => ProviderGeminiReserve | undefined;
  batchKey: () => ProviderGeminiBatchKey | undefined;
} {
  const { t } = useText();
  const calls = (): HostGeminiQuotaCalls => source()?.calls ?? window.marion.hostAdmin;
  const reserveSetting = createHostSetting<GeminiReserveSetting, number>({
    serverId: () => source()?.serverId,
    status,
    read: (serverId) => calls().getGeminiReserve(serverId),
    save: (percent, serverId) => calls().setGeminiReserve(percent, serverId),
    loadFailed: () => t("provider.settings.geminiReserveLoadFailed"),
  });
  const keySetting = createHostSetting<GeminiBatchKeyStatus, string | null>({
    serverId: () => (source()?.batchKey ? source()?.serverId : undefined),
    status,
    read: (serverId) => calls().getGeminiBatchKey(serverId),
    save: (key, serverId) => calls().setGeminiBatchKey(key, serverId),
    loadFailed: () => t("provider.settings.geminiBatchKeyLoadFailed"),
  });
  const reserve: ProviderGeminiReserve = {
    get value() {
      return reserveSetting.state.value;
    },
    get pending() {
      return reserveSetting.state.pending;
    },
    get error() {
      return reserveSetting.state.error;
    },
    onChange: (percent) => void reserveSetting.choose(percent),
  };
  const batchKey: ProviderGeminiBatchKey = {
    get value() {
      return keySetting.state.value;
    },
    get pending() {
      return keySetting.state.pending;
    },
    get error() {
      return keySetting.state.error;
    },
    onSave: (key) => void keySetting.choose(key),
  };
  return {
    reserve: () => (source() ? reserve : undefined),
    batchKey: () => (source()?.batchKey ? batchKey : undefined),
  };
}
