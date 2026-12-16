import { GEMINI_BATCH_KEY_ENV, type GeminiBatchKeyStatus } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { MarionSecretName, ProviderCredentialStore } from "./provider-credential-store";

const GEMINI_BATCH_KEY_SECRET: MarionSecretName = "marion:gemini-batch-api-key";

export type GeminiBatchKeyControl = ReturnType<typeof geminiBatchKeyControl>;

export function geminiBatchKeyControl(
  credentials: Pick<ProviderCredentialStore, "secret" | "setSecrets">,
  changed: () => void,
) {
  const status = (): GeminiBatchKeyStatus => ({ saved: credentials.secret(GEMINI_BATCH_KEY_SECRET) !== null });
  return {
    status,
    set: Effect.fn("GeminiBatchKey.set")(function* (key: string | null) {
      yield* credentials.setSecrets([[GEMINI_BATCH_KEY_SECRET, key === null ? null : key.trim()]]);
      changed();
      return status();
    }),
    environment: (): Record<string, string> => {
      const key = credentials.secret(GEMINI_BATCH_KEY_SECRET);
      return key === null ? {} : { [GEMINI_BATCH_KEY_ENV]: key };
    },
  };
}
