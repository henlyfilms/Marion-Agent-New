export interface HonestPart {
  text: string;
  marker: boolean;
}

const OTHER_LETTER = "(?!\\p{Script=Latin})\\p{L}";
const MARKED = new RegExp(
  `\\n| {16,}|[^\\P{Z} ]|[\\p{C}\\p{M}\\p{Default_Ignorable_Code_Point}\\u2800]|(?<letter>${OTHER_LETTER})`,
  "gu",
);

function lookAlikes(text: string): ReadonlySet<number> {
  return new Set(
    [...text.matchAll(/\S+/gu)]
      .filter(([word]) => /\p{Script=Latin}/u.test(word))
      .flatMap((word) => [...word[0].matchAll(new RegExp(OTHER_LETTER, "gu"))].map(({ index }) => word.index + index)),
  );
}

function markerFor(found: string): string {
  if (found === "\n") return "↵";
  if (found === "\t") return "⇥";
  if (found.startsWith(" ")) return `⟨${found.length} spaces⟩`;
  return `⟨U+${(found.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`;
}

export function honestText(text: string): HonestPart[] {
  const parts: HonestPart[] = [];
  const imitations = lookAlikes(text);
  let end = 0;
  const plain = (until: number) => {
    if (until > end) parts.push({ text: text.slice(end, until), marker: false });
  };
  for (const match of text.matchAll(MARKED)) {
    if (match.groups?.letter !== undefined && !imitations.has(match.index)) continue;
    plain(match.index);
    parts.push({ text: markerFor(match[0]), marker: true });
    end = match.index + match[0].length;
    if (match[0] === "\n") parts.push({ text: "\n", marker: false });
  }
  plain(text.length);
  return parts;
}
