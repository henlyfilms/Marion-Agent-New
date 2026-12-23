export interface HonestPart {
  readonly text: string;
  /** Stands for characters that do not show, or that change how the text around them shows. */
  readonly marker: boolean;
}

const LONG_SPACE = 16;
const HIDDEN = new RegExp(
  `\\n| {${LONG_SPACE},}|[^\\P{Z} ]|[\\p{C}\\p{M}\\p{Default_Ignorable_Code_Point}\\u2800]`,
  "gu",
);

const markerFor = (found: string) => {
  if (found === "\n") return "↵";
  if (found === "\t") return "⇥";
  if (found.startsWith(" ")) return `⟨${found.length} spaces⟩`;
  return `⟨U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
};

/** Text with a visible mark for each character that could hide or reorder a part of it. */
export function honestText(text: string): ReadonlyArray<HonestPart> {
  const parts: Array<HonestPart> = [];
  let end = 0;
  const plain = (until: number) => {
    if (until > end) parts.push({ text: text.slice(end, until), marker: false });
  };
  for (const match of text.matchAll(HIDDEN)) {
    plain(match.index);
    parts.push({ text: markerFor(match[0]), marker: true });
    end = match.index + match[0].length;
    if (match[0] === "\n") parts.push({ text: "\n", marker: false });
  }
  plain(text.length);
  return parts;
}
