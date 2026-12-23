import type { ChatMoveLeft } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ChatMoveError } from "./chatMovePackage.ts";

/** One part of a path the way a disk could read it: without case, hidden letters and end dots. */
const plainName = (name: string) =>
  name
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .toLowerCase()
    .replace(/[ .]+$/u, "");

/** Git runs programs that its own folder names, so nothing may ever arrive in there. */
export const isInGitStore = (file: string) =>
  file.split("/").some((name) => {
    const plain = plainName(name);
    return plain === ".git" || /^git~\d+$/u.test(plain);
  });

const AGENT_SETTINGS = [
  /(?:^|\/)\.claude(?:\/(?:settings(?:\.[^/]*)?\.json|hooks(?:\/.*)?|plugins(?:\/.*)?))?$/u,
  /(?:^|\/)\.mcp\.json$/u,
  /(?:^|\/)\.codex(?:\/.*)?$/u,
  /(?:^|\/)\.cursor(?:\/(?:mcp\.json|hooks\.json|hooks(?:\/.*)?))?$/u,
  /(?:^|\/)\.gemini(?:\/settings\.json)?$/u,
  /(?:^|\/)\.opencode(?:\/.*)?$/u,
  /(?:^|\/)opencode\.jsonc?$/u,
];

/** Settings that make an AI tool run commands by itself, without a question to the owner. */
export const isAgentSetting = (file: string) => {
  const plain = file.split("/").map(plainName).join("/");
  return AGENT_SETTINGS.some((shape) => shape.test(plain));
};

const STORE_PARTS = ["head", "objects", "refs"];

/**
 * A folder with these three parts is a Git store of its own, also without the name `.git`, and
 * Git reads its settings. The parts can arrive in different moves, so the disk counts too.
 */
export const makesGitStore = Effect.fn("chatMove.makesGitStore")(function* (
  root: string,
  files: ReadonlyArray<string>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const arriving = new Map<string, Set<string>>();
  for (const file of files) {
    const parts = file.split("/");
    for (const [depth, part] of parts.entries()) {
      const name = plainName(part);
      if (!STORE_PARTS.includes(name)) continue;
      const folder = parts.slice(0, depth).join("/");
      arriving.set(folder, (arriving.get(folder) ?? new Set()).add(name));
    }
  }
  for (const [folder, names] of arriving) {
    const here = yield* fileSystem
      .readDirectory(path.join(root, folder))
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const all = new Set([...names, ...here.map(plainName)]);
    if (STORE_PARTS.every((name) => all.has(name))) return true;
  }
  return false;
});

/** Refuses a folder of the chat that is a link to a place outside its project. */
export const stayInside = Effect.fn("chatMove.stayInside")(function* (top: string, folder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!(yield* fileSystem.exists(folder))) return;
  const [real, inner] = yield* Effect.all([fileSystem.realPath(top), fileSystem.realPath(folder)]);
  if (inner === real || inner.startsWith(`${real}${path.sep}`)) return;
  return yield* new ChatMoveError({
    reason: "refused",
    message: "The folder of this chat is a link to a place outside its project.",
  });
});

/** Tells the owner which settings stayed as they were, and where the others are. */
export const heldNote = (files: ReadonlyArray<string>, folder: string): ChatMoveLeft => ({
  what: files.join(", "),
  why: `These settings can make an AI tool run commands by itself, so the ones from the other computer were not used. They are in ${folder}.`,
});
