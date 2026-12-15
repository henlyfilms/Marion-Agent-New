import * as Schema from "effect/Schema";

import { ProviderDriverKind } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";

export const HostSetDefaultRuntimeModeInput = Schema.Struct({
  runtimeMode: Schema.NullOr(RuntimeMode),
});
export type HostSetDefaultRuntimeModeInput = typeof HostSetDefaultRuntimeModeInput.Type;

export const HostSetDefaultRuntimeModeResult = Schema.Struct({
  requested: Schema.NullOr(RuntimeMode),
  effective: RuntimeMode,
});
export type HostSetDefaultRuntimeModeResult = typeof HostSetDefaultRuntimeModeResult.Type;

export const HostSetProviderDriverEnabledInput = Schema.Struct({
  driver: ProviderDriverKind,
  enabled: Schema.Boolean,
});
export type HostSetProviderDriverEnabledInput = typeof HostSetProviderDriverEnabledInput.Type;

export const HostSetProviderDriverEnabledResult = Schema.Struct({
  disabledDrivers: Schema.Array(ProviderDriverKind),
});
export type HostSetProviderDriverEnabledResult = typeof HostSetProviderDriverEnabledResult.Type;

export class HostControlError extends Schema.TaggedError<HostControlError>()("HostControlError", {
  reason: Schema.Literals(["not-host", "failed"]),
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
