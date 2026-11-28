import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type {
  PasteProviderRelaySignInInput,
  SubmitProviderAccountCodeLoginInput,
  SubmitProviderCodeLoginInput,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { normalizePastedCode } from "../../backend/agent/cli-code-login";
import { AgentLifecycleFailed, type AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { CustomProviderChanges, PeerCustomProviderChanges } from "../custom-provider-changes";
import type { LocalSignInPages } from "../local-sign-in-pages";
import type { ProviderCredentialStore } from "../provider-credential-store";
import type { ProviderRuntimeManager } from "../provider-runtime-manager";
import { parseProviderId } from "./app-inputs";
import {
  parseDeleteCustomProvider,
  parseSaveCustomProvider,
  parseUpdateCustomProvider,
} from "./custom-provider-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import {
  parseConnectProviderAccountInput,
  parseDownloadableProviderId,
  parseProviderApiKeyInput,
  parseRemoveProviderAccountInput,
  signInCodexWithApiKey,
} from "./provider-handlers";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { isObject, requireString } from "./validation";

interface ProviderAdminIpcDependencies {
  service: Pick<
    AgentService,
    | "startProviderCodeLogin"
    | "submitProviderCodeLogin"
    | "cancelProviderCodeLogin"
    | "startProviderAccountCodeLogin"
    | "submitProviderAccountCodeLogin"
    | "providerAccountCodeLoginStatus"
    | "cancelProviderAccountSignIn"
    | "changeProviderCredential"
    | "clearProviderCredential"
    | "signInCodexWithApiKey"
  >;
  credentials: Pick<ProviderCredentialStore, "status" | "set" | "clear">;
  runtimes: Pick<
    ProviderRuntimeManager,
    "getStatus" | "download" | "cancel" | "checkForUpdates" | "ensureKeyProviderCli"
  >;
  customProviders: PeerCustomProviderChanges & Pick<CustomProviderChanges, "update">;
  signInPages: Pick<LocalSignInPages, "paste">;
}

export function providerAdminIpcHandlers({
  service,
  credentials,
  runtimes,
  customProviders,
  signInPages,
}: ProviderAdminIpcDependencies): Pick<IpcGroupHandlers, "providerAdmin"> {
  return {
    providerAdmin: {
      startCodeLogin: scopedHandler(parseProviderId, (provider) =>
        runCauseEffect(service.startProviderCodeLogin(provider, true)),
      ),
      submitCodeLogin: scopedHandler(parseSubmitCodeLoginInput, ({ provider, code }) =>
        service.submitProviderCodeLogin(provider, code),
      ),
      cancelCodeLogin: scopedHandler(parseProviderId, (provider) =>
        runCauseEffect(service.cancelProviderCodeLogin(provider)),
      ),
      startAccountCodeLogin: scopedHandler(parseConnectProviderAccountInput, ({ provider, accountId }) =>
        runCauseEffect(service.startProviderAccountCodeLogin(provider, accountId)),
      ),
      submitAccountCodeLogin: scopedHandler(parseSubmitAccountCodeLoginInput, async ({ provider, accountId, code }) =>
        service.submitProviderAccountCodeLogin(provider, accountId, code),
      ),
      accountCodeLoginStatus: scopedHandler(parseRemoveProviderAccountInput, ({ provider, accountId }) =>
        Promise.resolve(service.providerAccountCodeLoginStatus(provider, accountId)),
      ),
      cancelAccountCodeLogin: scopedHandler(parseRemoveProviderAccountInput, async ({ provider, accountId }) => {
        await runCauseEffect(service.cancelProviderAccountSignIn(provider, accountId));
      }),
      pasteRelaySignIn: scopedHandler(parsePasteRelaySignInInput, ({ provider, address }) =>
        runCauseEffect(signInPages.paste(provider, address)),
      ),
      getApiKeyState: scopedHandler(parseProviderId, (provider) => ({
        provider,
        status: credentials.status(provider),
      })),
      setApiKey: scopedHandler(parseProviderApiKeyInput, async ({ provider, key }) => {
        if (provider === "codex") return signInCodexWithApiKey(service, key);
        await runCauseEffect(runtimes.ensureKeyProviderCli(provider));
        return runCauseEffect(
          service.changeProviderCredential(provider, () =>
            credentials
              .set(provider, key)
              .pipe(
                Effect.mapError(
                  (error) => new AgentLifecycleFailed({ operation: "changeProviderCredential", cause: error.cause }),
                ),
              ),
          ),
        );
      }),
      clearApiKey: scopedHandler(parseProviderId, (provider) =>
        runCauseEffect(
          service.clearProviderCredential(provider, () =>
            credentials
              .clear(provider)
              .pipe(
                Effect.mapError(
                  (error) => new AgentLifecycleFailed({ operation: "changeProviderCredential", cause: error.cause }),
                ),
              ),
          ),
        ),
      ),
      getRuntimes: scopedQueryHandler(() => runtimes.getStatus()),
      downloadRuntime: scopedHandler(parseDownloadableProviderId, (provider) =>
        runCauseEffect(runtimes.download(provider)),
      ),
      cancelRuntime: scopedHandler(parseDownloadableProviderId, (provider) =>
        runCauseEffect(runtimes.cancel(provider)),
      ),
      checkRuntimeUpdates: scopedQueryHandler(() => runCauseEffect(runtimes.checkForUpdates())),
      listCustomProviders: scopedQueryHandler(() => customProviders.list()),
      saveCustomProvider: scopedHandler(parseSaveCustomProvider, (input) =>
        runCauseEffect(customProviders.save(input)),
      ),
      updateCustomProvider: scopedHandler(parseUpdateCustomProvider, (input) =>
        runCauseEffect(customProviders.update(input)),
      ),
      deleteCustomProvider: scopedHandler(parseDeleteCustomProvider, ({ id }) =>
        runCauseEffect(customProviders.remove(id)),
      ),
    },
  };
}

function parseSubmitCodeLoginInput(value: unknown): SubmitProviderCodeLoginInput {
  if (!isDynamicRecord(value) || !isString(value.code)) throw new Error(sourceText("error.provider.codeLoginBadCode"));
  return { provider: parseProviderId(value.provider), code: normalizePastedCode(value.code) };
}

function parseSubmitAccountCodeLoginInput(value: unknown): SubmitProviderAccountCodeLoginInput {
  const { provider, code } = parseSubmitCodeLoginInput(value);
  return {
    ...parseRemoveProviderAccountInput({ provider, accountId: isDynamicRecord(value) ? value.accountId : null }),
    code,
  };
}

function parsePasteRelaySignInInput(value: unknown): PasteProviderRelaySignInInput {
  if (!isObject(value)) throw new Error(sourceText("error.mcp.relayAddressInvalid"));
  return {
    provider: parseProviderId(value.provider),
    address: requireString(value.address, "Address", INPUT_LIMITS.signInRelayAddress),
  };
}
