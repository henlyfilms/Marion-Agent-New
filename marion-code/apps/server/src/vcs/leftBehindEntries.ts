/** The arguments that make Git list how `tree` differs from `base`, for `leftBehindEntries`. */
export const rawDiffArgs = (base: string, tree: string) => [
  "diff-tree",
  "-r",
  "-z",
  "--raw",
  "--no-abbrev",
  "--no-renames",
  base,
  tree,
];

/**
 * Finds the files in such a list that must stay on this computer. `indexInfo` puts them back as
 * `base` has them; a file that only `base` has stays deleted.
 */
export const leftBehindEntries = (
  rawDiff: string,
  leaveBehind: (file: string) => boolean,
): { readonly files: ReadonlyArray<string>; readonly indexInfo: string } => {
  const records = rawDiff.split("\0");
  const files: Array<string> = [];
  let indexInfo = "";
  for (let at = 0; at + 1 < records.length; at += 2) {
    const [baseMode = "", mode = "", baseObject = ""] = records[at]!.slice(1).split(" ");
    const file = records[at + 1]!;
    if (/^0+$/u.test(mode) || !leaveBehind(file)) continue;
    files.push(file);
    indexInfo += `${/^0+$/u.test(baseMode) ? "0" : baseMode} ${baseObject}\t${file}\0`;
  }
  return { files, indexInfo };
};
