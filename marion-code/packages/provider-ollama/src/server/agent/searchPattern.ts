const CLASS_NAMES: Readonly<Record<string, string>> = {
  d: "[:digit:]",
  s: "[:space:]",
  w: "[:alnum:]_",
};
const CONTROL_CHARACTERS: Readonly<Record<string, string>> = { t: "\t", f: "\f", v: "\v" };
const QUANTIFIER = /^(?:[*+?]|\{\d+(?:,\d*)?\})/;
const SPECIAL_CHARACTER = /[.[\](){}*+?^$|\\]/;
const LETTER_OR_DIGIT = /[A-Za-z0-9]/;

interface ReadPart {
  readonly text: string;
  readonly end: number;
}

function readCharacterClass(pattern: string, start: number): ReadPart | undefined {
  const negated = pattern[start + 1] === "^";
  const first = start + (negated ? 2 : 1);
  let index = first;
  let body = "";
  let closing = "";
  let caret = "";
  let hyphen = "";
  let afterSet = false;
  while (index < pattern.length && pattern[index] !== "]") {
    const character = pattern[index]!;
    const escaped = character === "\\" ? pattern[index + 1] : undefined;
    const value = escaped ?? character;
    const set = escaped === undefined ? undefined : CLASS_NAMES[escaped];
    const alone = index === first || afterSet || pattern[index + 1] === "]";
    index += escaped === undefined ? 1 : 2;
    if (character === "\\" && escaped === undefined) return undefined;
    if (set !== undefined) body += set;
    else if (escaped !== undefined && LETTER_OR_DIGIT.test(escaped)) {
      const control = CONTROL_CHARACTERS[escaped];
      if (control === undefined) return undefined;
      body += control;
    } else if (value === "]") closing = "]";
    else if (value === "^") caret = "^";
    else if (value === "-" && (escaped !== undefined || alone)) hyphen = "-";
    else if (value === "[" && /^[:.=]/.test(pattern.slice(index))) return undefined;
    else body += value;
    afterSet = set !== undefined;
  }
  if (index >= pattern.length) return undefined;
  const members = `${closing}${body}`;
  if (members === "" && hyphen === "") {
    return caret === "" ? undefined : { text: negated ? "[^^]" : "\\^", end: index + 1 };
  }
  const inside = members === "" ? `${hyphen}${caret}` : `${members}${caret}${hyphen}`;
  return { text: `[${negated ? "^" : ""}${inside}]`, end: index + 1 };
}

function readEscape(escaped: string | undefined): string | undefined {
  if (escaped === undefined) return undefined;
  const set = CLASS_NAMES[escaped];
  if (set !== undefined) return `[${set}]`;
  const control = CONTROL_CHARACTERS[escaped];
  if (control !== undefined) return control;
  if (escaped === "b" || escaped === "B") return `\\${escaped}`;
  const opposite = CLASS_NAMES[escaped.toLowerCase()];
  if (opposite !== undefined) return `[^${opposite}]`;
  if (LETTER_OR_DIGIT.test(escaped)) return undefined;
  return SPECIAL_CHARACTER.test(escaped) ? `\\${escaped}` : escaped;
}

export function posixPattern(pattern: string): string | undefined {
  let result = "";
  let index = 0;
  while (index < pattern.length) {
    const character = pattern[index]!;
    if (character === "[") {
      const part = readCharacterClass(pattern, index);
      if (part === undefined) return undefined;
      result += part.text;
      index = part.end;
      continue;
    }
    if (character === "\\") {
      const text = readEscape(pattern[index + 1]);
      if (text === undefined) return undefined;
      result += text;
      index += 2;
      continue;
    }
    if (pattern.startsWith("(?", index)) {
      if (pattern[index + 2] !== ":") return undefined;
      result += "(";
      index += 3;
      continue;
    }
    const quantifier = QUANTIFIER.exec(pattern.slice(index))?.[0];
    if (quantifier === undefined) {
      result += character === "{" || character === "}" ? `\\${character}` : character;
      index += 1;
      continue;
    }
    const lazy = pattern[index + quantifier.length] === "?" ? 1 : 0;
    result += quantifier;
    index += quantifier.length + lazy;
  }
  return result;
}
