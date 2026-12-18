import {
  AuthFilesystemReadScope,
  EnvironmentAuthorizationError,
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
} from "@marion-code/contracts";
import { expandHomePath } from "@marion-code/provider-core/server/pathExpansion";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

export const PHONE_CLIENT_HEADER = "x-marion-agent-phone";

export type PhonePathDecision =
  | "known root"
  | "inside a known root"
  | "checked by the server"
  | "not a host path"
  | "refused";

export const PHONE_PATH_FIELDS: Readonly<Record<string, PhonePathDecision>> = {
  "server.getProviderRuntimeModeLimits .cwd": "known root",
  "server.listTextGeneratorModels .config.baseUrl": "refused",
  "server.reportClientActivity .scopes[]<vcs-status>.cwd": "known root",
  "server.reportClientActivity .scopes[]<git-refs>.cwd": "known root",
  "projects.listEntries .cwd": "known root",
  "projects.listEntries .directoryPath": "inside a known root",
  "projects.listIgnoredFiles .cwd": "known root",
  "projects.readFile .cwd": "known root",
  "projects.readFile .relativePath": "inside a known root",
  "projects.searchContents .cwd": "known root",
  "projects.searchEntries .cwd": "known root",
  "assets.createUrl .resource<workspace-file>.path": "checked by the server",
  "assets.createUrl .resource<media-file>.path": "inside a known root",
  "assets.createUrl .resource<draft-workspace-file>.cwd": "known root",
  "assets.createUrl .resource<draft-workspace-file>.path": "inside a known root",
  "assets.createUrl .resource<attachment>.fileName": "not a host path",
  "assets.createUrl .resource<project-favicon>.cwd": "known root",
  "assets.createUrl .resource<project-favicon>.path": "checked by the server",
  "assets.createUrl .resource<native-app-icon>.app<app-path>.path": "refused",
  "assets.createUrl .resource<github-media>.cwd": "known root",
  "assets.createUrl .resource<github-media>.url": "checked by the server",
  "assets.persistChatAttachments .attachments[]<image>.dataUrl": "not a host path",
  "assets.persistChatAttachments .attachments[]<image>.source.accessibility.root":
    "not a host path",
  "assets.persistChatAttachments .attachments[]<image>.source.appIconDataUrl": "not a host path",
  "subscribeVcsStatus .cwd": "known root",
  "subscribeVcsStatus .omitWorkingTreeFiles": "not a host path",
  "subscribeVcsBranch .cwd": "known root",
  "vcs.refreshBranch .cwd": "known root",
  "vcs.refreshStatus .cwd": "known root",
  "vcs.listRefs .cwd": "known root",
  "review.getBranchCommits .cwd": "known root",
  "review.getDiffPreview .cwd": "known root",
  "review.getDiffPreview .includeFileFingerprints": "not a host path",
  "review.getDiffPreview .file": "inside a known root",
  "review.getDiffPreview .file.path": "inside a known root",
  "review.getDiffPreview .file.previousPath": "inside a known root",
  "review.getDiffFileContents .cwd": "known root",
  "review.getDiffFileContents .oldPath": "inside a known root",
  "review.getDiffFileContents .newPath": "inside a known root",
  "subscribeServerConfig .workspaceSnapshotsOnDemand": "not a host path",
  "subscribeServerConfig .modelCapabilityProfiles": "not a host path",
  "orchestration.getWorkflowScript .scriptPath": "checked by the server",
  "orchestration.getWorktreeThreadIds .worktreePath": "not a host path",
  "orchestration.getThreadProjection .omitCheckpointFiles": "not a host path",
  "orchestration.launchThread .workspaceStrategy": "known root",
  "orchestration.launchThread .workspaceStrategy<existing_worktree>.worktreePath": "known root",
  "orchestration.launchThread .workspaceStrategy<worktree>.repositories[].path": "known root",
  "orchestration.launchThread .hostOptions.mcpServers[*].transport<http>.url": "refused",
  "orchestration.launchThread .hostOptions.additionalDirectories": "refused",
  "orchestration.dispatchCommand <thread.create>.worktreePath": "known root",
  "orchestration.dispatchCommand <thread.create>.importedNativeThread.metadata.cursorStoreCwd":
    "refused",
  "orchestration.dispatchCommand <thread.create>.initialMessage.workspaceStrategy": "refused",
  "orchestration.dispatchCommand <thread.create>.initialMessage.workspaceStrategy<existing_worktree>.worktreePath":
    "refused",
  "orchestration.dispatchCommand <thread.create>.initialMessage.workspaceStrategy<worktree>.repositories[].path":
    "refused",
  "orchestration.dispatchCommand <thread.metadata.update>.worktreePath": "known root",
  "orchestration.dispatchCommand <thread.metadata.update>.expectedWorktreePath": "not a host path",
  "orchestration.dispatchCommand <thread.metadata.update>.linkedPullRequest.url": "refused",
  "orchestration.dispatchCommand <message.dispatch>.dispatchMode<defer_start>.workspaceStrategy":
    "refused",
  "orchestration.dispatchCommand <message.dispatch>.dispatchMode<defer_start>.workspaceStrategy<existing_worktree>.worktreePath":
    "refused",
  "orchestration.dispatchCommand <message.dispatch>.dispatchMode<defer_start>.workspaceStrategy<worktree>.repositories[].path":
    "refused",
  "orchestration.dispatchCommand <checkpoint.rollback>.restoreFiles": "not a host path",
};

export const PHONE_TEXT_ONLY_FIELDS: ReadonlyArray<RegExp> = [
  /\.context\.records\[\]/u,
  /\.attachments\[\]<image>\.source\./u,
  /\.attachmentsByQuestionId\[\*\]\[\]<image>\.source\./u,
];

type PhonePathTarget =
  | { readonly kind: "root"; readonly path: string }
  | { readonly kind: "inside"; readonly root: string; readonly path: string }
  | { readonly kind: "thread"; readonly threadId: string; readonly path: string }
  | { readonly kind: "refused" };

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (fields: Fields, name: string): string | null => {
  const value = fields[name];
  return typeof value === "string" ? value : null;
};

const record = (fields: Fields, name: string): Fields | null => {
  const value = fields[name];
  return isFields(value) ? value : null;
};

const root = (fields: Fields, name: string): ReadonlyArray<PhonePathTarget> => {
  const value = text(fields, name);
  return value === null ? [] : [{ kind: "root", path: value }];
};

const inside = (fields: Fields, cwd: string, name: string): ReadonlyArray<PhonePathTarget> => {
  const base = text(fields, cwd);
  const value = text(fields, name);
  if (value === null) return [];
  return base === null ? [{ kind: "refused" }] : [{ kind: "inside", root: base, path: value }];
};

const workspaceStrategy = (strategy: Fields | null): ReadonlyArray<PhonePathTarget> => {
  if (strategy === null) return [];
  const repositories = strategy["repositories"];
  return [
    ...root(strategy, "worktreePath"),
    ...(Array.isArray(repositories)
      ? repositories.flatMap((repository) => (isFields(repository) ? root(repository, "path") : []))
      : []),
  ];
};

const assetTargets = (resource: Fields | null): ReadonlyArray<PhonePathTarget> => {
  if (resource === null) return [];
  switch (resource["_tag"]) {
    case "media-file": {
      const threadId = text(resource, "threadId");
      const path = text(resource, "path");
      return threadId === null || path === null
        ? [{ kind: "refused" }]
        : [{ kind: "thread", threadId, path }];
    }
    case "draft-workspace-file":
      return [...root(resource, "cwd"), ...inside(resource, "cwd", "path")];
    case "project-favicon":
    case "github-media":
      return root(resource, "cwd");
    case "native-app-icon":
      return record(resource, "app")?.["_tag"] === "app-path" ? [{ kind: "refused" }] : [];
    default:
      return [];
  }
};

const commandTargets = (command: Fields): ReadonlyArray<PhonePathTarget> => {
  switch (command["type"]) {
    case "thread.create":
    case "thread.metadata.update":
      return root(command, "worktreePath");
    default:
      return [];
  }
};

export const phonePathTargets = (
  method: string,
  payload: unknown,
): ReadonlyArray<PhonePathTarget> => {
  if (!isFields(payload)) return [];
  switch (method) {
    case WS_METHODS.serverGetProviderRuntimeModeLimits:
    case WS_METHODS.projectsListIgnoredFiles:
    case WS_METHODS.projectsSearchContents:
    case WS_METHODS.projectsSearchEntries:
    case WS_METHODS.subscribeVcsStatus:
    case WS_METHODS.subscribeVcsBranch:
    case WS_METHODS.vcsRefreshBranch:
    case WS_METHODS.vcsRefreshStatus:
    case WS_METHODS.vcsListRefs:
    case WS_METHODS.reviewGetBranchCommits:
      return root(payload, "cwd");
    case WS_METHODS.serverListTextGeneratorModels:
      return payload["config"] === undefined ? [] : [{ kind: "refused" }];
    case WS_METHODS.serverReportClientActivity: {
      const scopes = payload["scopes"];
      return Array.isArray(scopes)
        ? scopes.flatMap((scope) => (isFields(scope) ? root(scope, "cwd") : []))
        : [];
    }
    case WS_METHODS.projectsListEntries:
      return [...root(payload, "cwd"), ...inside(payload, "cwd", "directoryPath")];
    case WS_METHODS.projectsReadFile:
      return [...root(payload, "cwd"), ...inside(payload, "cwd", "relativePath")];
    case WS_METHODS.reviewGetDiffPreview: {
      const file = record(payload, "file");
      const cwd = text(payload, "cwd");
      return [
        ...root(payload, "cwd"),
        ...(file === null || cwd === null
          ? []
          : [
              ...inside({ ...file, cwd }, "cwd", "path"),
              ...inside({ ...file, cwd }, "cwd", "previousPath"),
            ]),
      ];
    }
    case WS_METHODS.reviewGetDiffFileContents:
      return [
        ...root(payload, "cwd"),
        ...inside(payload, "cwd", "oldPath"),
        ...inside(payload, "cwd", "newPath"),
      ];
    case WS_METHODS.assetsCreateUrl:
      return assetTargets(record(payload, "resource"));
    case ORCHESTRATION_V2_WS_METHODS.launchThread:
      return [
        ...workspaceStrategy(record(payload, "workspaceStrategy")),
        ...(payload["hostOptions"] === undefined ? [] : [{ kind: "refused" } as const]),
      ];
    case ORCHESTRATION_V2_WS_METHODS.dispatchCommand:
      return commandTargets(payload);
    default:
      return [];
  }
};

export const phonePathRefused = (method: string) =>
  new EnvironmentAuthorizationError({
    message: `A phone can use ${method} only for files inside a known workspace.`,
    requiredScope: AuthFilesystemReadScope,
  });

export interface PhoneWorkspaceGuardOptions {
  readonly contains: (realPath: string) => Effect.Effect<boolean>;
  readonly threadRoot: (threadId: string) => Effect.Effect<string | null>;
}

export const makePhoneWorkspaceGuard = Effect.fn("PhoneWorkspaceGuard.make")(function* (
  options: PhoneWorkspaceGuardOptions,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const resolve = (value: string, base: string | null): string | null => {
    const expanded = expandHomePath(value, home);
    if (path.isAbsolute(expanded)) return path.resolve(expanded);
    return base === null ? null : path.resolve(base, expanded);
  };
  const realPath = (target: string) =>
    fileSystem.realPath(target).pipe(
      Effect.catch(() =>
        fileSystem
          .realPath(path.dirname(target))
          .pipe(Effect.map((directory) => path.join(directory, path.basename(target)))),
      ),
      Effect.orElseSucceed(() => null),
    );
  const known = (target: string | null) =>
    target === null
      ? Effect.succeed(false)
      : Effect.flatMap(realPath(target), (real) =>
          real === null ? Effect.succeed(false) : options.contains(real),
        );
  const allowed = (target: PhonePathTarget): Effect.Effect<boolean> => {
    switch (target.kind) {
      case "root":
        return known(resolve(target.path, null));
      case "inside": {
        const base = resolve(target.root, null);
        return Effect.flatMap(known(base), (ok) =>
          ok ? known(resolve(target.path, base)) : Effect.succeed(false),
        );
      }
      case "thread":
        return Effect.flatMap(options.threadRoot(target.threadId), (base) =>
          known(resolve(target.path, base)),
        );
      case "refused":
        return Effect.succeed(false);
    }
  };
  return (method: string, payload: unknown): Effect.Effect<void, EnvironmentAuthorizationError> =>
    Effect.forEach(phonePathTargets(method, payload), allowed).pipe(
      Effect.flatMap((results) =>
        results.every(Boolean) ? Effect.void : Effect.fail(phonePathRefused(method)),
      ),
    );
});
