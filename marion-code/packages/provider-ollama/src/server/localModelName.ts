/** Same names as `packages/brand/src/local-model-name.ts` in Marion Agent. */
const FULL_CAPITALS = /^(?:\d+(?:\.\d+)?[bm]|a\d+b|[er]\d+[a-z]?|mlx|moe|it|gpt|oss|glm|vl|ocr)$/iu;
const FORMAT_WORDS = /^(?:gguf|latest|q\d\w*|fp16|bf16|fp32)$/iu;
const FORMAT_SUFFIX = /[-_.](?:gguf|q\d(?:_[a-z\d]+)*|fp16|bf16|fp32)$/iu;
const KNOWN_WORDS: Readonly<Record<string, string>> = {
  deepseek: "DeepSeek",
  qwq: "QwQ",
  llava: "LLaVA",
};

function readableWord(word: string): string {
  if (FULL_CAPITALS.test(word)) return word.toUpperCase();
  return KNOWN_WORDS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1);
}

function withoutFormat(value: string): string {
  let current = value;
  let previous = "";
  while (previous !== current) {
    previous = current;
    current = current.replace(FORMAT_SUFFIX, "");
  }
  return FORMAT_WORDS.test(current) ? "" : current;
}

export function localModelName(rawName: string): string {
  const [name = "", tag = ""] = (rawName.split("/").filter(Boolean).at(-1) ?? "").split(":");
  const words = [name, tag].flatMap((part) => withoutFormat(part).split(/[-_]+/u)).filter(Boolean);
  return words.map(readableWord).join(" ") || rawName;
}

export function localModelNames(rawNames: readonly string[]): string[] {
  const names = rawNames.map(localModelName);
  return names.map((name, index) =>
    names.some((other, otherIndex) => other === name && otherIndex !== index)
      ? `${name} (${rawNames[index]})`
      : name,
  );
}
