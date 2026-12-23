import { join } from "node:path";
import { realFiles } from "./real-files";

const { chmod, lstat, readdir, rm } = realFiles.promises;

const REMOVAL = { recursive: true, force: true, maxRetries: 10, retryDelay: 150 } as const;

const OWNER_FULL_ACCESS = 0o700;

export async function removeTree(path: string): Promise<void> {
  try {
    await rm(path, REMOVAL);
  } catch (error) {
    if (process.platform === "win32" || !isPermissionRefusal(error)) throw error;
    await grantOwnerFolderAccess(path).catch(() => {
      throw error;
    });
    await rm(path, REMOVAL);
  }
}

function isPermissionRefusal(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "EACCES" || error.code === "EPERM");
}

async function grantOwnerFolderAccess(path: string): Promise<void> {
  const entry = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  });
  if (!entry?.isDirectory()) return;
  if ((entry.mode & OWNER_FULL_ACCESS) !== OWNER_FULL_ACCESS) await chmod(path, entry.mode | OWNER_FULL_ACCESS);
  for (const child of await readdir(path, { withFileTypes: true }))
    if (child.isDirectory()) await grantOwnerFolderAccess(join(path, child.name));
}
