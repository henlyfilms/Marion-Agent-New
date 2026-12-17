import {
  AGENT_PROVIDERS,
  type AgentProviderId,
  isAgentProvider,
  MANAGED_RUNTIME_PROVIDERS,
  type ManagedProviderId,
} from "@marion/contracts/agent-providers";
import { HIDDEN_BY_DEFAULT_PROVIDERS } from "@marion/contracts/provider-visibility";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect, Result, Schema, Semaphore } from "effect";
import { isMissingFileError } from "../backend/file-errors";
import { PreferenceFileFailure, readPreferenceFile, writePreferenceFile } from "./preference-file";

const ProviderUseFile = Schema.Struct({
  version: Schema.Literal(1),
  off: Schema.Array(Schema.Literals(AGENT_PROVIDERS.filter((provider) => provider !== "acp"))),
  installed: Schema.optional(Schema.Array(Schema.String)),
  hidden: Schema.optional(Schema.Array(Schema.String)),
});
const decodeProviderUseFile = Schema.decodeUnknownResult(ProviderUseFile);

function withKnownOffProviders(value: DynamicRecord): DynamicRecord {
  return Array.isArray(value.off) ? { ...value, off: value.off.filter(isAgentProvider) } : value;
}

const DEFAULT_HIDDEN: readonly AgentProviderId[] = HIDDEN_BY_DEFAULT_PROVIDERS;

interface ProviderUseState {
  off: readonly AgentProviderId[];
  installed: readonly ManagedProviderId[];
  hidden: readonly AgentProviderId[] | null;
}

function isManagedProviderId(value: string): value is ManagedProviderId {
  return MANAGED_RUNTIME_PROVIDERS.some((provider) => provider === value);
}

export class ProviderUseSettingsStore {
  readonly #path: string;
  readonly #writes = Semaphore.makeUnsafe(1);
  #off: AgentProviderId[] = [];
  #installed: ManagedProviderId[] = [];
  #hidden: AgentProviderId[] | null = null;
  #readOnly = false;

  constructor(path: string) {
    this.#path = path;
  }

  readonly load = Effect.fn("ProviderUseSettings.load")(function* (this: ProviderUseSettingsStore) {
    const result = yield* Effect.result(
      readPreferenceFile(this.#path, (value) => {
        const decoded = decodeProviderUseFile(isDynamicRecord(value) ? withKnownOffProviders(value) : value);
        return Result.isSuccess(decoded)
          ? {
              off: [...decoded.success.off],
              installed: (decoded.success.installed ?? []).filter(isManagedProviderId),
              hidden: decoded.success.hidden?.filter(isAgentProvider) ?? null,
            }
          : null;
      }),
    );
    if (Result.isFailure(result)) {
      if (isMissingFileError(result.failure.cause)) return;
      if (!(result.failure.cause instanceof SyntaxError)) return yield* result.failure;
    } else if (result.success) {
      this.#off = result.success.off;
      this.#installed = result.success.installed;
      this.#hidden = result.success.hidden;
      return;
    }
    this.#readOnly = true;
  }).bind(this);

  off(): readonly AgentProviderId[] {
    return [...this.#off];
  }

  installed(): readonly ManagedProviderId[] {
    return [...this.#installed];
  }

  hidden(): readonly AgentProviderId[] {
    return [...(this.#hidden ?? DEFAULT_HIDDEN)];
  }

  hiddenSaved(): boolean {
    return this.#hidden !== null;
  }

  notShown(): readonly AgentProviderId[] {
    return [...new Set([...this.#off, ...this.hidden()])];
  }

  readonly set = Effect.fn("ProviderUseSettings.set")(function* (
    this: ProviderUseSettingsStore,
    provider: AgentProviderId,
    on: boolean,
  ) {
    return yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const off = this.#off.filter((id) => id !== provider);
        if (!on) off.push(provider);
        yield* this.#write({ off, installed: this.#installed, hidden: this.#hidden });
        this.#off = off;
      }).pipe(Effect.uninterruptible),
    );
  }).bind(this);

  readonly setInstalled = Effect.fn("ProviderUseSettings.setInstalled")(function* (
    this: ProviderUseSettingsStore,
    provider: ManagedProviderId,
    chosen: boolean,
  ) {
    return yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const installed = this.#installed.filter((id) => id !== provider);
        if (chosen) installed.push(provider);
        yield* this.#write({ off: this.#off, installed, hidden: this.#hidden });
        this.#installed = installed;
      }).pipe(Effect.uninterruptible),
    );
  }).bind(this);

  readonly setHidden = Effect.fn("ProviderUseSettings.setHidden")(function* (
    this: ProviderUseSettingsStore,
    provider: AgentProviderId,
    hidden: boolean,
  ) {
    return yield* this.#writes.withPermit(
      Effect.gen({ self: this }, function* () {
        const next = this.hidden().filter((id) => id !== provider);
        if (hidden) next.push(provider);
        yield* this.#write({ off: this.#off, installed: this.#installed, hidden: next });
        this.#hidden = next;
      }).pipe(Effect.uninterruptible),
    );
  }).bind(this);

  #write({ off, installed, hidden }: ProviderUseState) {
    if (this.#readOnly)
      return Effect.fail(
        new PreferenceFileFailure({ cause: new Error(sourceText("error.provider.useSettingsReadOnly")) }),
      );
    const file = {
      version: 1,
      off,
      ...(installed.length > 0 ? { installed } : {}),
      ...(hidden === null ? {} : { hidden }),
    };
    return writePreferenceFile(this.#path, file, { createDirectory: true });
  }
}
