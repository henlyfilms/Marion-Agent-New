import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface UsagePriceRequest {
  readonly model: string | null;
}

export const usagePriceRequestAtom = Atom.make<UsagePriceRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("usage:price-request"),
);

export function requestUsagePrices(request: UsagePriceRequest | null): void {
  appAtomRegistry.set(usagePriceRequestAtom, request);
}
