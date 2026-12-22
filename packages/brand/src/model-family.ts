import type { ProviderLogoVariant } from "./provider-logo-shape";

export type ModelFamilyLogo = Extract<
  ProviderLogoVariant,
  "qwen" | "muse" | "llama" | "gemma" | "phi" | "mistral" | "deepseek" | "kimi" | "ollama"
>;

const FAMILY_PATTERNS: readonly (readonly [RegExp, ModelFamilyLogo])[] = [
  [/^(?:qwen|qwq|qvq)/u, "qwen"],
  [/^muse/u, "muse"],
  [/^(?:llama|codellama|tinyllama|meta-llama|llava)/u, "llama"],
  [/^(?:gemma|codegemma|shieldgemma|medgemma)/u, "gemma"],
  [/^phi/u, "phi"],
  [/^(?:mistral|mixtral|codestral|devstral|magistral|ministral)/u, "mistral"],
  [/^deepseek/u, "deepseek"],
  [/^(?:kimi|moonshot)/u, "kimi"],
];

const NAMESPACE_HOSTS = /^(?:hf\.co|huggingface\.co|registry\.ollama\.ai)$/u;

const VARIANT_SUFFIXES =
  /[-_.](?:abliterated|uncensored|mlx|gguf|instruct|chat|it|base|latest|q\d\w*|fp16|bf16|\d+(?:\.\d+)?[bm])$/u;

function modelNameSegments(modelId: string): string[] {
  const segments = modelId
    .trim()
    .split("/")
    .filter((segment) => segment.length > 0);
  while (segments.length > 1 && NAMESPACE_HOSTS.test((segments[0] ?? "").toLowerCase())) segments.shift();
  return segments.reverse();
}

export function modelFamilyName(segment: string): string {
  let name = segment.toLowerCase();
  const tag = name.indexOf(":");
  if (tag >= 0) name = name.slice(0, tag);
  let previous = "";
  while (previous !== name) {
    previous = name;
    name = name.replace(VARIANT_SUFFIXES, "");
  }
  return name;
}

export function resolveModelFamilyLogo(
  modelId: string | null | undefined,
  provider?: string | null,
): ModelFamilyLogo | null {
  if (modelId) {
    for (const segment of modelNameSegments(modelId)) {
      const name = modelFamilyName(segment);
      const family = FAMILY_PATTERNS.find(([pattern]) => pattern.test(name))?.[1];
      if (family) return family;
    }
  }
  return provider === "ollama" ? "ollama" : null;
}
