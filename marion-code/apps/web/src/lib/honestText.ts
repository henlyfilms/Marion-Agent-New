export interface HonestPart {
  readonly text: string;
  /** Stands for characters that do not show, that change the text around them, or that look like others. */
  readonly marker: boolean;
}

const LONG_SPACE = 16;
const OTHER_LETTER = "(?!\\p{Script=Latin})\\p{L}";
const MARKED = new RegExp(
  `\\n| {${LONG_SPACE},}|[^\\P{Z} ]|[\\p{C}\\p{M}\\p{Default_Ignorable_Code_Point}\\u2800]|(?<letter>${OTHER_LETTER})`,
  "gu",
);

/** Where a letter of another script stands in a word with Latin letters, such as a Cyrillic `а`. */
const lookAlikes = (text: string) =>
  new Set(
    [...text.matchAll(/\S+/gu)]
      .filter((word) => /\p{Script=Latin}/u.test(word[0]))
      .flatMap((word) =>
        [...word[0].matchAll(new RegExp(OTHER_LETTER, "gu"))].map(
          (letter) => word.index + letter.index,
        ),
      ),
  );

const markerFor = (found: string) => {
  if (found === "\n") return "↵";
  if (found === "\t") return "⇥";
  if (found.startsWith(" ")) return `⟨${found.length} spaces⟩`;
  return `⟨U+${found.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;
};

/** Text with a visible mark for each character that could hide, reorder or imitate a part of it. */
export function honestText(text: string): ReadonlyArray<HonestPart> {
  const parts: Array<HonestPart> = [];
  let end = 0;
  const plain = (until: number) => {
    if (until > end) parts.push({ text: text.slice(end, until), marker: false });
  };
  const imitations = lookAlikes(text);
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
