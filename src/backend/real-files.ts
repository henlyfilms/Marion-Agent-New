import * as nodeFs from "node:fs";
import { createRequire } from "node:module";

export const realFiles: typeof nodeFs = process.versions.electron
  ? createRequire(import.meta.url)("original-fs")
  : nodeFs;
