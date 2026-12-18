const CONTEXT_LINES = 3;
const LARGEST_PATCH_CHARACTERS = 200_000;
const NO_FINAL_NEWLINE = "\\ No newline at end of file";

interface SplitText {
  readonly lines: ReadonlyArray<string>;
  readonly endsWithNewline: boolean;
}

const splitText = (text: string): SplitText => {
  if (text.length === 0) return { lines: [], endsWithNewline: true };
  const endsWithNewline = text.endsWith("\n");
  return { lines: (endsWithNewline ? text.slice(0, -1) : text).split("\n"), endsWithNewline };
};

const range = (start: number, count: number): string =>
  count === 0 ? `${start},0` : `${start + 1},${count}`;

export function changedLinesPatch(before: string, after: string): string | undefined {
  if (before === after) return undefined;
  const old = splitText(before);
  const next = splitText(after);
  const sameLine = (oldIndex: number, nextIndex: number): boolean =>
    old.lines[oldIndex] === next.lines[nextIndex] &&
    (oldIndex === old.lines.length - 1 && !old.endsWithNewline) ===
      (nextIndex === next.lines.length - 1 && !next.endsWithNewline);
  const shortest = Math.min(old.lines.length, next.lines.length);
  let head = 0;
  while (head < shortest && sameLine(head, head)) head += 1;
  let tail = 0;
  while (
    tail < shortest - head &&
    sameLine(old.lines.length - 1 - tail, next.lines.length - 1 - tail)
  ) {
    tail += 1;
  }
  const start = Math.max(0, head - CONTEXT_LINES);
  const oldEnd = old.lines.length - tail;
  const nextEnd = next.lines.length - tail;
  const trailing = Math.min(CONTEXT_LINES, tail);
  const output: Array<string> = [
    `@@ -${range(start, oldEnd + trailing - start)} +${range(start, nextEnd + trailing - start)} @@`,
  ];
  const push = (mark: " " | "-" | "+", side: SplitText, index: number) => {
    output.push(`${mark}${side.lines[index] ?? ""}`);
    if (index === side.lines.length - 1 && !side.endsWithNewline) output.push(NO_FINAL_NEWLINE);
  };
  for (let index = start; index < head; index += 1) push(" ", old, index);
  for (let index = head; index < oldEnd; index += 1) push("-", old, index);
  for (let index = head; index < nextEnd; index += 1) push("+", next, index);
  for (let index = oldEnd; index < oldEnd + trailing; index += 1) push(" ", old, index);
  const patch = `${output.join("\n")}\n`;
  return patch.length > LARGEST_PATCH_CHARACTERS ? undefined : patch;
}
