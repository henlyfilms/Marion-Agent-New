import type { AgentProviderId } from "@marion/contracts/ipc";
import type { JSX } from "@solidjs/web";
import { createContext, type ParentProps, useContext } from "solid-js";

type HiddenProviders = () => readonly AgentProviderId[];

const NONE: readonly AgentProviderId[] = [];
const HiddenProvidersContext = createContext<HiddenProviders>(() => NONE);

export function HiddenProvidersProvider(props: ParentProps<{ hidden: HiddenProviders }>): JSX.Element {
  return <HiddenProvidersContext value={props.hidden}>{props.children}</HiddenProvidersContext>;
}

export function useHiddenProviders(): HiddenProviders {
  return useContext(HiddenProvidersContext);
}

export function providerHidden(
  hidden: readonly AgentProviderId[],
  provider: AgentProviderId,
  keep?: AgentProviderId | null,
): boolean {
  return provider !== keep && hidden.includes(provider);
}
