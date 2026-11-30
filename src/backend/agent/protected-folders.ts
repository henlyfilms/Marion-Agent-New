import { realpath } from "node:fs/promises";
import { dirname, parse, resolve } from "node:path";
import { folderInside } from "@marion/contracts/ipc";

export async function realFolder(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

export async function isProtectedFolder(
  path: string,
  roots: readonly string[],
  sharedRoot: string,
  userDataPath: string,
): Promise<boolean> {
  const [marion, userData] = await Promise.all([realFolder(dirname(sharedRoot)), realFolder(userDataPath)]);
  return (
    parse(path).root === path ||
    folderInside(userData, path) ||
    folderInside(marion, path) ||
    [marion, userData, ...roots].some((root) => folderInside(path, root))
  );
}
