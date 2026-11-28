import type { AgentProviderId } from "@marion/contracts/ipc";
import type { ProviderCodeLoginState } from "@marion/ui/components/ProviderCodeLoginDialog";
import type { ProviderConnection } from "@marion/ui/components/ProviderPicker";

export type ProviderCodeLoginOpener = "composer";

export interface ProviderUseApp {
  provider: AgentProviderId;
  opener: ProviderCodeLoginOpener | null;
}

export interface ProviderConnectionApi extends ProviderConnection {
  provider: () => AgentProviderId | null;
  state: () => ProviderCodeLoginState;
  opener: () => ProviderCodeLoginOpener | null;
  connect: (provider: AgentProviderId, opener?: ProviderCodeLoginOpener) => Promise<void>;
  alternative: (provider: AgentProviderId, opener?: ProviderCodeLoginOpener) => void;
  useApp: () => ProviderUseApp | null;
  closeUseApp: () => void;
  openAppDownload?: (() => void) | undefined;
  submit: (code: string) => void;
  cancel: () => void;
  openVerificationUrl: (url: string) => void;
  openRelayPage: () => Promise<void>;
  pasteRelayAddress: (address: string) => Promise<void>;
}
