import * as Schema from "effect/Schema";

export const OLLAMA_AGENT_STEER_METHOD = "_marion-code/ollama/steer";
export const OLLAMA_AGENT_MODEL_OPTION = "model";
export const OLLAMA_AGENT_MODE_OPTION = "mode";
export const OLLAMA_AGENT_ACCESS_OPTION = "access";
export const OLLAMA_AGENT_WORKSPACE_ACCESS = "workspace";
export const OLLAMA_AGENT_FULL_ACCESS = "full";

export interface OllamaAgentConfig {
  readonly baseUrl: string;
  readonly models: ReadonlyArray<{ readonly name: string; readonly sizeBytes?: number }>;
  readonly defaultModel: string;
  readonly contextWindow?: number;
  readonly compactionWindow?: number;
  readonly totalMemoryBytes: number;
  readonly sessionDirectory: string;
  readonly environment: NodeJS.ProcessEnv;
}

export const OllamaSteerRequest = Schema.Struct({ sessionId: Schema.String, text: Schema.String });
