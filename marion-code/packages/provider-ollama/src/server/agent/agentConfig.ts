import * as Schema from "effect/Schema";

export const OLLAMA_AGENT_COMMAND = "ollama-agent";
export const OLLAMA_AGENT_CONFIG_ENV = "MARION_CODE_OLLAMA_AGENT_CONFIG";
export const OLLAMA_AGENT_STEER_METHOD = "_marion-code/ollama/steer";
export const OLLAMA_AGENT_MODEL_OPTION = "model";
export const OLLAMA_AGENT_MODE_OPTION = "mode";
export const OLLAMA_AGENT_ACCESS_OPTION = "access";
export const OLLAMA_AGENT_WORKSPACE_ACCESS = "workspace";
export const OLLAMA_AGENT_FULL_ACCESS = "full";

export const OllamaAgentConfig = Schema.Struct({
  baseUrl: Schema.String,
  models: Schema.Array(
    Schema.Struct({ name: Schema.String, sizeBytes: Schema.optionalKey(Schema.Number) }),
  ),
  defaultModel: Schema.String,
  contextWindow: Schema.optionalKey(Schema.Number),
  compactionWindow: Schema.optionalKey(Schema.Number),
  totalMemoryBytes: Schema.Number,
  sessionDirectory: Schema.String,
});
export type OllamaAgentConfig = typeof OllamaAgentConfig.Type;

export const OllamaAgentConfigJson = Schema.fromJsonString(OllamaAgentConfig);
export const OllamaSteerRequest = Schema.Struct({ sessionId: Schema.String, text: Schema.String });
