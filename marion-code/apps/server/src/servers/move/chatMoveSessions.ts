import {
  ClaudeSettings,
  CodexSettings,
  type OrchestrationV2ProviderThread,
  ProviderInstanceId,
  type ServerSettings,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveClaudeHomePath } from "../../provider/Drivers/ClaudeHome.ts";
import { resolveCodexHomeLayout } from "../../provider/Drivers/CodexHomeLayout.ts";

const decodeClaude = Schema.decodeUnknownOption(ClaudeSettings);
const decodeCodex = Schema.decodeUnknownOption(CodexSettings);

export type SessionDriver = "claudeAgent" | "codex";

export const isSessionDriver = (driver: string): driver is SessionDriver =>
  driver === "claudeAgent" || driver === "codex";

/** Claude shortens longer names in its own way, so such a folder cannot be named here. */
const MAX_CLAUDE_FOLDER_NAME = 200;
export const claudeProjectFolder = (realPath: string) => {
  const name = realPath.replace(/[^A-Za-z0-9]/gu, "-");
  return name.length > MAX_CLAUDE_FOLDER_NAME ? null : name;
};

/** The folder in which a provider account keeps its conversations. */
export const sessionHome = Effect.fn("chatMove.sessionHome")(function* (
  settings: Pick<ServerSettings, "providerInstances">,
  driver: SessionDriver,
  instanceId: string,
) {
  const path = yield* Path.Path;
  const instance = settings.providerInstances[ProviderInstanceId.make(instanceId)];
  if (instance === undefined && instanceId !== driver) return null;
  const hostEnvironment = yield* HostProcess.Environment;
  const configured = (name: string) => {
    const value = instance?.environment?.findLast((variable) => variable.name === name)?.value;
    return typeof value === "string" ? value : hostEnvironment[name];
  };
  if (driver === "claudeAgent") {
    const config = decodeClaude(instance?.config ?? {});
    if (Option.isNone(config)) return null;
    const home = yield* resolveClaudeHomePath(config.value, {
      CLAUDE_CONFIG_DIR: configured("CLAUDE_CONFIG_DIR"),
    });
    return path.join(home, "projects");
  }
  const config = decodeCodex(instance?.config ?? {});
  if (Option.isNone(config)) return null;
  const codexHome = configured("CODEX_HOME")?.trim() ?? "";
  const layout = yield* resolveCodexHomeLayout(
    config.value.homePath.trim() === "" && config.value.shadowHomePath.trim() === "" && codexHome
      ? { ...config.value, homePath: codexHome }
      : config.value,
  );
  return path.join(layout.sharedHomePath, "sessions");
});

const list = (fileSystem: FileSystem.FileSystem, folder: string) =>
  fileSystem.readDirectory(folder).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));

const filesBelow = Effect.fnUntraced(function* (root: string, folder: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const found: Array<string> = [];
  const pending = [folder];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    for (const name of yield* list(fileSystem, path.join(root, next))) {
      const relative = `${next}/${name}`;
      const full = path.join(root, relative);
      const isLink = yield* fileSystem.readLink(full).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (isLink) continue;
      const info = yield* fileSystem.stat(full).pipe(Effect.option);
      if (Option.isNone(info)) continue;
      if (info.value.type === "Directory") pending.push(relative);
      else if (info.value.type === "File") found.push(relative);
    }
  }
  return found;
});

export interface SessionFile {
  readonly file: string;
  readonly path: string;
}

/** The provider's own record of one conversation. Empty when it has none on this computer. */
export const findSessionFiles = Effect.fn("chatMove.findSessionFiles")(function* (
  home: string,
  driver: SessionDriver,
  nativeId: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!/^[A-Za-z0-9_-]{8,128}$/u.test(nativeId)) return [];
  if (driver === "claudeAgent") {
    const candidates: Array<{ readonly folder: string; readonly time: number }> = [];
    for (const name of yield* list(fileSystem, home)) {
      const folder = path.join(home, name);
      const info = yield* fileSystem
        .stat(path.join(folder, `${nativeId}.jsonl`))
        .pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      candidates.push({
        folder,
        time: Option.match(info.value.mtime, { onNone: () => 0, onSome: (at) => at.getTime() }),
      });
    }
    const newest = candidates.toSorted((left, right) => right.time - left.time)[0];
    if (newest === undefined) return [];
    return [`${nativeId}.jsonl`, ...(yield* filesBelow(newest.folder, nativeId))].map(
      (relative): SessionFile => ({ file: path.join(newest.folder, relative), path: relative }),
    );
  }
  const ending = `-${nativeId.toLowerCase()}.jsonl`;
  for (const year of (yield* list(fileSystem, home)).toSorted().toReversed()) {
    for (const month of (yield* list(fileSystem, path.join(home, year))).toSorted().toReversed()) {
      const days = yield* list(fileSystem, path.join(home, year, month));
      for (const day of days.toSorted().toReversed()) {
        const folder = path.join(home, year, month, day);
        const name = (yield* list(fileSystem, folder)).find(
          (entry) => entry.startsWith("rollout-") && entry.toLowerCase().endsWith(ending),
        );
        if (name !== undefined) {
          return [{ file: path.join(folder, name), path: `${year}/${month}/${day}/${name}` }];
        }
      }
    }
  }
  return [];
});

/** Where a conversation that came from another computer belongs, or null when it cannot. */
export const sessionTarget = Effect.fn("chatMove.sessionTarget")(function* (input: {
  readonly home: string;
  readonly driver: SessionDriver;
  readonly path: string;
  /** The real path of the folder that the chat works in here. */
  readonly root: string;
}) {
  const path = yield* Path.Path;
  const safe =
    input.driver === "claudeAgent"
      ? /^[A-Za-z0-9_-]{8,128}(?:\.jsonl|(?:\/[A-Za-z0-9._-]+)+)$/u
      : /^\d{4}\/\d{2}\/\d{2}\/rollout-[A-Za-z0-9._-]+\.jsonl$/u;
  if (!safe.test(input.path) || input.path.split("/").includes("..")) return null;
  if (input.driver === "codex") return path.join(input.home, input.path);
  const folder = claudeProjectFolder(input.root);
  return folder === null ? null : path.join(input.home, folder, input.path);
});

export const nativeSessionsOf = (
  providerThreads: ReadonlyArray<
    Pick<OrchestrationV2ProviderThread, "driver" | "providerInstanceId" | "nativeThreadRef">
  >,
) => {
  const found = new Map<
    string,
    { readonly driver: string; readonly instanceId: string; readonly nativeId: string }
  >();
  for (const { driver, providerInstanceId, nativeThreadRef } of providerThreads) {
    if (nativeThreadRef?.nativeId == null) continue;
    found.set(`${driver}:${nativeThreadRef.nativeId}`, {
      driver,
      instanceId: providerInstanceId,
      nativeId: nativeThreadRef.nativeId,
    });
  }
  return [...found.values()];
};
