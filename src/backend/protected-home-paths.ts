import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

const PROTECTED_HOME_FOLDERS: readonly (readonly string[])[] = [
  ["Pictures", "Photos Library.photoslibrary"],
  ["Music"],
  ["Movies"],
  ["Library", "Mail"],
  ["Library", "Messages"],
];

const PROTECTED_LIBRARY_BUNDLE = /\.(?:photoslibrary|photolibrary|musiclibrary|tvlibrary|aplibrary)$/iu;

function isSameOrInside(target: string, folder: string): boolean {
  return target === folder || target.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

export function isProtectedHomePath(path: string, home: string = homedir()): boolean {
  const target = resolve(path);
  const root = resolve(home);
  if (target === root) return true;
  if (target.split(sep).some((part) => PROTECTED_LIBRARY_BUNDLE.test(part))) return true;
  return PROTECTED_HOME_FOLDERS.some((parts) => isSameOrInside(target, join(root, ...parts)));
}
