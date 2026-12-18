import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

export interface WorkspaceAccess {
  readonly cwd: string;
  readonly additionalDirectories: ReadonlyArray<string>;
  readonly fullAccess: boolean;
}

export class WorkspaceAccessError extends Schema.TaggedError<WorkspaceAccessError>()(
  "WorkspaceAccessError",
  {
    path: Schema.String,
    reason: Schema.Literals(["invalid", "outside", "unreadable", "git"]),
    cwd: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalid":
        return `The path ${JSON.stringify(this.path)} is not valid. Use a path in the working directory or a full path.`;
      case "outside":
        return `The path ${JSON.stringify(this.path)} is outside the folders of this thread. Access is refused.${
          this.cwd === undefined
            ? ""
            : ` The working directory is ${this.cwd}. Give a path that starts there, such as src/app.ts.`
        }`;
      case "unreadable":
        return `The path ${JSON.stringify(this.path)} cannot be checked. Access is refused.`;
      case "git":
        return `The path ${JSON.stringify(this.path)} is in the Git data folder. Use Git commands to change it.`;
    }
  }
}

const isNotFound = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "NotFound";

const canonicalPath = Effect.fn("OllamaWorkspace.canonicalPath")(function* (
  requested: string,
  absolute: string,
): Effect.fn.Return<string, WorkspaceAccessError, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const refuse = (cause: unknown) =>
    new WorkspaceAccessError({ path: requested, reason: "unreadable", cause });
  const missing: Array<string> = [];
  let candidate = absolute;
  while (true) {
    const real = yield* fileSystem.realPath(candidate).pipe(
      Effect.map((value): string | undefined => value),
      Effect.catchIf(isNotFound, () => Effect.undefined),
      Effect.mapError(refuse),
    );
    if (real !== undefined) return path.resolve(real, ...missing);
    const linkExists = yield* fileSystem.lstat(candidate).pipe(
      Effect.as(true),
      Effect.catchIf(isNotFound, () => Effect.succeed(false)),
      Effect.mapError(refuse),
    );
    if (linkExists) return yield* refuse(undefined);
    const parent = path.dirname(candidate);
    if (parent === candidate) return yield* refuse(undefined);
    missing.unshift(path.basename(candidate));
    candidate = parent;
  }
});

const GIT_DATA_NAME = /^(?:\.git|git~\d+)$/i;

const namesGitData = (value: string): boolean =>
  value.split(/[\\/]/).some((part) => GIT_DATA_NAME.test(part.replace(/[. ]+$/, "")));

export const workspaceRoots = Effect.fn("OllamaWorkspace.workspaceRoots")(function* (
  access: WorkspaceAccess,
) {
  const roots: Array<string> = [];
  for (const directory of [access.cwd, ...access.additionalDirectories]) {
    const root = yield* canonicalPath(directory, directory).pipe(Effect.option);
    if (root._tag === "Some") roots.push(root.value);
  }
  return roots;
});

export const resolveWorkspacePath = Effect.fn("OllamaWorkspace.resolveWorkspacePath")(function* (
  access: WorkspaceAccess,
  requested: string,
  intent: "read" | "write",
): Effect.fn.Return<string, WorkspaceAccessError, FileSystem.FileSystem | Path.Path> {
  const path = yield* Path.Path;
  if (
    requested.trim().length === 0 ||
    requested.includes("\0") ||
    /^~(?:[\\/]|$)/.test(requested) ||
    /^[a-z][a-z0-9+.-]+:\/\//i.test(requested)
  ) {
    return yield* new WorkspaceAccessError({ path: requested, reason: "invalid" });
  }
  const absolute = path.isAbsolute(requested)
    ? requested
    : `${access.cwd}${access.cwd.endsWith(path.sep) ? "" : path.sep}${requested}`;
  const canonical = yield* canonicalPath(requested, absolute);
  if (access.fullAccess) return canonical;
  const root = (yield* workspaceRoots(access)).find((candidate) => {
    const relative = path.relative(candidate, canonical);
    return (
      relative === "" ||
      (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
    );
  });
  if (root === undefined) {
    return yield* new WorkspaceAccessError({
      path: requested,
      reason: "outside",
      cwd: access.cwd,
    });
  }
  if (intent === "write" && namesGitData(path.relative(root, canonical))) {
    return yield* new WorkspaceAccessError({ path: requested, reason: "git" });
  }
  return canonical;
});
