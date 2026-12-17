import type { OllamaMessage, OllamaModelDetails, OllamaToolDefinition } from "./ollamaChat.ts";

const WINDOW_STEPS = [8_192, 16_384, 32_768, 65_536] as const;
const SMALLEST_AUTOMATIC_WINDOW = WINDOW_STEPS[0];
const REMOTE_SERVER_WINDOW = 16_384;
const UNKNOWN_MODEL_LIMIT = 8_192;
const MEMORY_SHARE = 0.5;
const CACHE_BYTES_PER_VALUE = 2;
const FALLBACK_CACHE_BYTES_PER_TOKEN = 400_000;
const CHARACTERS_PER_TOKEN = 3.5;
const TOKENS_PER_IMAGE = 1_200;

const positiveInteger = (value: unknown): number | undefined => {
  const parsed = typeof value === "string" ? Number(value.trim() || Number.NaN) : value;
  return typeof parsed === "number" && Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const modelNumber = (info: Readonly<Record<string, unknown>>, name: string): number | undefined => {
  const architecture = info["general.architecture"];
  const value =
    typeof architecture === "string"
      ? info[`${architecture}.${name}`]
      : Object.entries(info).find(([key]) => key.endsWith(`.${name}`))?.[1];
  return positiveInteger(value);
};

export const modelContextLimit = (details: OllamaModelDetails): number | undefined =>
  modelNumber(details.modelInfo, "context_length");

const modelFileWindow = (details: OllamaModelDetails): number | undefined =>
  positiveInteger(/^\s*num_ctx\s+(\d+)\s*$/m.exec(details.parameters)?.[1]);

const cacheBytesPerToken = (details: OllamaModelDetails): number => {
  const info = details.modelInfo;
  const layers = modelNumber(info, "block_count");
  const heads = modelNumber(info, "attention.head_count");
  const cacheHeads = modelNumber(info, "attention.head_count_kv") ?? heads;
  const embedding = modelNumber(info, "embedding_length");
  const keyLength =
    modelNumber(info, "attention.key_length") ??
    (embedding === undefined || heads === undefined ? undefined : embedding / heads);
  if (layers === undefined || cacheHeads === undefined || keyLength === undefined) {
    return FALLBACK_CACHE_BYTES_PER_TOKEN;
  }
  return 2 * layers * cacheHeads * keyLength * CACHE_BYTES_PER_VALUE;
};

export interface ContextWindowInput {
  readonly details: OllamaModelDetails;
  readonly configured: number | undefined;
  readonly environmentValue: string | undefined;
  readonly modelSizeBytes: number | undefined;
  readonly totalMemoryBytes: number;
  readonly serverOnThisComputer: boolean;
}

export function chooseContextWindow(input: ContextWindowInput): number {
  const limit = modelContextLimit(input.details);
  const bounded = (window: number) => (limit === undefined ? window : Math.min(window, limit));
  const chosen =
    positiveInteger(input.configured) ??
    positiveInteger(input.environmentValue) ??
    modelFileWindow(input.details);
  if (chosen !== undefined) return bounded(chosen);
  if (input.details.remote) return limit ?? REMOTE_SERVER_WINDOW;
  if (limit === undefined) return UNKNOWN_MODEL_LIMIT;
  if (!input.serverOnThisComputer) return bounded(REMOTE_SERVER_WINDOW);
  const spare = input.totalMemoryBytes * MEMORY_SHARE - (input.modelSizeBytes ?? 0);
  const affordable = spare / cacheBytesPerToken(input.details);
  const step = WINDOW_STEPS.findLast((candidate) => candidate <= affordable);
  return bounded(step ?? SMALLEST_AUTOMATIC_WINDOW);
}

export function isServerOnThisComputer(baseUrl: string): boolean {
  if (!URL.canParse(baseUrl)) return false;
  const host = new URL(baseUrl).hostname.replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

const messageCharacters = (message: OllamaMessage): number =>
  message.content.length +
  (message.thinking?.length ?? 0) +
  (message.tool_calls === undefined ? 0 : JSON.stringify(message.tool_calls).length) +
  16;

export function estimateTokens(
  messages: ReadonlyArray<OllamaMessage>,
  tools: ReadonlyArray<OllamaToolDefinition>,
): number {
  let characters = tools.length === 0 ? 0 : JSON.stringify(tools).length;
  let images = 0;
  for (const message of messages) {
    characters += messageCharacters(message);
    images += message.images?.length ?? 0;
  }
  return Math.ceil(characters / CHARACTERS_PER_TOKEN) + images * TOKENS_PER_IMAGE;
}

export const replyReserve = (numCtx: number): number =>
  Math.min(8_192, Math.max(512, Math.floor(numCtx * 0.2)));

export const promptLimit = (numCtx: number, compactionWindow: number | undefined): number =>
  Math.min(numCtx - replyReserve(numCtx), compactionWindow ?? Number.POSITIVE_INFINITY);

export const toolOutputCharacters = (numCtx: number): number =>
  Math.min(48_000, Math.max(2_000, Math.floor(numCtx * CHARACTERS_PER_TOKEN * 0.2)));
