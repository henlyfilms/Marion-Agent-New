import {
  CustomModelSetting,
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  TrimmedString,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const OLLAMA_DEFAULT_BASE_URL = "http://127.0.0.1:11434";
export const OLLAMA_HARNESS_BINARY = "opencode";

export const OllamaSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    baseUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Ollama address",
        description: "Leave blank to use Ollama on this computer.",
        providerSettingsForm: {
          placeholder: OLLAMA_DEFAULT_BASE_URL,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    binaryPath: makeBinaryPathSetting(OLLAMA_HARNESS_BINARY).pipe(
      Schema.annotateKey({
        title: "Agent binary path",
        description: "Path to the OpenCode binary that runs the agent for Ollama models.",
        providerSettingsForm: {
          placeholder: OLLAMA_HARNESS_BINARY,
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["baseUrl", "binaryPath"],
  },
);
export type OllamaSettings = typeof OllamaSettings.Type;
