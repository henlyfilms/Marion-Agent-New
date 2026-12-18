import {
  CustomModelSetting,
  makeProviderSettingsSchema,
  TrimmedString,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const OLLAMA_DEFAULT_BASE_URL = "http://127.0.0.1:11434";

const CONTEXT_WINDOW_PATTERN = /^(?:|[1-9]\d{3,6})$/;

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
    contextWindow: TrimmedString.check(Schema.isPattern(CONTEXT_WINDOW_PATTERN)).pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Context window",
        description:
          "The number of tokens that a model keeps in memory, from 1,000 to 9,999,999. Leave blank to choose a size for the model and the memory of this computer.",
        providerSettingsForm: {
          placeholder: "Automatic",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    binaryPath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["baseUrl", "contextWindow"],
  },
);
export type OllamaSettings = typeof OllamaSettings.Type;

export const ollamaContextWindow = (
  settings: Pick<OllamaSettings, "contextWindow">,
): number | undefined =>
  settings.contextWindow.length === 0 ? undefined : Number(settings.contextWindow);
