import { stripMarkdownPreview } from "../features/sidebar/sidebar-preview-text";

export interface MatchPart {
  text: string;
  match: boolean;
}

export function normalizedSearchText(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase();
}

function loweredForMatching(text: string): string | undefined {
  const lowered = text.toLocaleLowerCase();
  return lowered.length === text.length ? lowered : undefined;
}

export function matchParts(text: string, query: string): MatchPart[] {
  const needle = normalizedSearchText(query);
  const lowered = loweredForMatching(text);
  if (!needle || lowered === undefined) return [{ text, match: false }];
  const parts: MatchPart[] = [];
  let cursor = 0;
  let index = lowered.indexOf(needle);
  while (index >= 0) {
    if (index > cursor) parts.push({ text: text.slice(cursor, index), match: false });
    parts.push({ text: text.slice(index, index + needle.length), match: true });
    cursor = index + needle.length;
    index = lowered.indexOf(needle, cursor);
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), match: false });
  return parts;
}

export function snippetAround(text: string, query: string, lead = 32): string {
  const needle = normalizedSearchText(query);
  const index = needle ? (loweredForMatching(text)?.indexOf(needle) ?? -1) : -1;
  if (index <= lead) return text;
  const start = index - lead;
  const wordStart = text.indexOf(" ", start);
  const from = wordStart >= 0 && wordStart < index ? wordStart + 1 : start;
  return `…${text.slice(from)}`;
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function plainSearchText(text: string): string {
  return stripMarkdownPreview(
    text
      .replace(/```[^\n`]*\n?([\s\S]*?)```/gu, " $1 ")
      .replace(/```[^\n`]*\n?/gu, " ")
      .replace(/<\/?[a-zA-Z][^<>]*>/gu, " ")
      .replace(/^\s*\|?(\s*:?-{3,}:?\s*\|)+\s*:?-*:?\s*$/gmu, " ")
      .replace(/\s*\|\s*/gu, " ")
      .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gu, (_, name: string) =>
        name === "#39" ? "'" : (HTML_ENTITIES[name] ?? ""),
      ),
  );
}
