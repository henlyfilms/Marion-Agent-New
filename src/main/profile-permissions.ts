import { closeSync, constants, fchmodSync, fstatSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { sourceText } from "@marion/i18n/source";

export function ensurePrivateProfile(path: string): void {
  const directory = resolve(path);
  if (directory === dirname(directory) || directory === resolve(homedir()))
    throw new Error(sourceText("error.app.profileExpected"));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const handle = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(handle);
    if (process.getuid && info.uid !== process.getuid()) throw new Error(sourceText("error.app.profileOtherUser"));
    if ((info.mode & 0o7777) !== 0o700) fchmodSync(handle, 0o700);
  } finally {
    closeSync(handle);
  }
}

export function readPrivateKeyText(path: string): string {
  const handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(handle);
    if (!info.isFile() || (process.getuid && info.uid !== process.getuid()))
      throw new Error(sourceText("error.app.privateKeyExpected"));
    if ((info.mode & 0o7777) !== 0o600) fchmodSync(handle, 0o600);
    return readFileSync(handle, "utf8");
  } finally {
    closeSync(handle);
  }
}
