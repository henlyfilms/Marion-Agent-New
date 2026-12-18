import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, describe, expect } from "@effect/vitest";
import { WsRpcGroup } from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SchemaAST from "effect/SchemaAST";

import {
  makePhoneWorkspaceGuard,
  PHONE_PATH_FIELDS,
  PHONE_TEXT_ONLY_FIELDS,
} from "./PhoneWorkspaceGuard.ts";

const PATH_LIKE = /path|cwd|url|uri|folder|root|dir|file|location|href|worktree|workspace/iu;

const actionsSource = readFileSync(
  fileURLToPath(
    new URL("../../../../../src/main/phone-access/phone-code-actions.ts", import.meta.url),
  ),
  "utf8",
);

const listed = (name: string): ReadonlySet<string> => {
  const start = actionsSource.indexOf(`export const ${name} = [`);
  const end = actionsSource.indexOf("] as const", start);
  return new Set(
    [...actionsSource.slice(start, end).matchAll(/"([^"]+)"/gu)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
};

const commandKeys = (): ReadonlySet<string> => {
  const start = actionsSource.indexOf("export const PHONE_CODE_COMMAND_FIELDS = {");
  const end = actionsSource.indexOf("} as const", start);
  return new Set(
    [...actionsSource.slice(start, end).matchAll(/^ {2}"([^"]+)":/gmu)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    ),
  );
};

const variantTag = (ast: SchemaAST.AST): string => {
  if (ast._tag !== "Objects") return "";
  for (const property of ast.propertySignatures) {
    if ((property.name === "type" || property.name === "_tag") && property.type._tag === "Literal")
      return `<${String(property.type.literal)}>`;
  }
  return "";
};

const pathFields = (
  ast: SchemaAST.AST,
  trail: string,
  seen: ReadonlySet<SchemaAST.AST>,
  keep: (variant: string) => boolean,
  found: Set<string>,
): void => {
  if (seen.has(ast)) return;
  const next = new Set(seen).add(ast);
  switch (ast._tag) {
    case "Objects":
      for (const property of ast.propertySignatures) {
        const name = String(property.name);
        if (PATH_LIKE.test(name)) found.add(`${trail}.${name}`);
        pathFields(property.type, `${trail}.${name}`, next, () => true, found);
      }
      for (const index of ast.indexSignatures)
        pathFields(index.type, `${trail}[*]`, next, () => true, found);
      return;
    case "Arrays":
      for (const element of [...ast.elements, ...ast.rest])
        pathFields(element, `${trail}[]`, next, () => true, found);
      return;
    case "Union":
      for (const member of ast.types) {
        const tag = variantTag(member);
        if (keep(tag)) pathFields(member, `${trail}${tag}`, next, () => true, found);
      }
      return;
    case "Suspend":
      pathFields(ast.thunk(), trail, next, keep, found);
      return;
    default:
      for (const link of ast.encoding ?? []) pathFields(link.to, trail, next, keep, found);
  }
};

describe("phone path fields", () => {
  it("gives every path-like field of an action the phone may use a decision", () => {
    const allowed = listed("PHONE_CODE_ALLOWED_ACTIONS");
    const commands = commandKeys();
    expect(allowed.size).toBeGreaterThan(50);
    expect(commands.has("message.dispatch")).toBe(true);
    const undecided: Array<string> = [];
    for (const [tag, rpc] of WsRpcGroup.requests) {
      if (!allowed.has(tag)) continue;
      const found = new Set<string>();
      const keep =
        tag === "orchestration.dispatchCommand"
          ? (variant: string) => commands.has(variant.slice(1, -1))
          : () => true;
      pathFields(SchemaAST.toType(rpc.payloadSchema.ast), "", new Set(), keep, found);
      for (const field of found) {
        const key = `${tag} ${field}`;
        if (PHONE_PATH_FIELDS[key] !== undefined) continue;
        if (PHONE_TEXT_ONLY_FIELDS.some((pattern) => pattern.test(field))) continue;
        undecided.push(key);
      }
    }
    expect(undecided).toEqual([]);
  });
});

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "marion-code-phone-guard-" }),
  );
  const project = path.join(base, "project");
  const home = path.join(base, "home");
  yield* fileSystem.makeDirectory(path.join(project, "src"), { recursive: true });
  yield* fileSystem.makeDirectory(home, { recursive: true });
  yield* fileSystem.writeFileString(path.join(project, "src", "index.ts"), "export {};\n");
  yield* fileSystem.writeFileString(path.join(home, "fake-key"), "not a real key\n");
  yield* fileSystem.symlink(path.join(home, "fake-key"), path.join(project, "leaves"));
  const guard = yield* makePhoneWorkspaceGuard({
    contains: (realPath) =>
      Effect.succeed(realPath === project || realPath.startsWith(`${project}${path.sep}`)),
    threadRoot: (threadId) => Effect.succeed(threadId === "thread-1" ? project : null),
  }).pipe(Effect.provideService(HostProcess.HomeDirectory, home));
  const passes = (method: string, payload: unknown) =>
    Effect.map(Effect.exit(guard(method, payload)), Exit.isSuccess);
  return { project, home, passes, path };
});

it.layer(NodeServices.layer)("makePhoneWorkspaceGuard", (it) => {
  it.effect("reads a project file and refuses paths that leave the project", () =>
    Effect.gen(function* () {
      const { project, home, passes } = yield* setup;
      const read = (cwd: string, relativePath: string) =>
        passes("projects.readFile", { cwd, relativePath });
      expect(yield* read(project, "src/index.ts")).toBe(true);
      expect(yield* read(project, "src/missing.ts")).toBe(true);
      expect(yield* read(project, `${home}/fake-key`)).toBe(false);
      expect(yield* read(project, "../home/fake-key")).toBe(false);
      expect(yield* read(project, "leaves")).toBe(false);
      expect(yield* read(project, "~/fake-key")).toBe(false);
      expect(yield* read(home, "fake-key")).toBe(false);
    }),
  );

  it.effect("checks the cwd of listing, search, review and source control", () =>
    Effect.gen(function* () {
      const { project, home, passes } = yield* setup;
      for (const method of [
        "projects.searchEntries",
        "projects.searchContents",
        "projects.listIgnoredFiles",
        "subscribeVcsStatus",
        "vcs.refreshStatus",
        "review.getBranchCommits",
      ]) {
        expect(yield* passes(method, { cwd: project })).toBe(true);
        expect(yield* passes(method, { cwd: home })).toBe(false);
      }
      expect(yield* passes("projects.listEntries", { cwd: project, directoryPath: "src" })).toBe(
        true,
      );
      expect(yield* passes("projects.listEntries", { cwd: project, directoryPath: ".." })).toBe(
        false,
      );
      expect(
        yield* passes("review.getDiffFileContents", {
          cwd: project,
          oldPath: "src/index.ts",
          newPath: "src/index.ts",
        }),
      ).toBe(true);
      expect(
        yield* passes("review.getDiffFileContents", {
          cwd: project,
          oldPath: "src/index.ts",
          newPath: "leaves",
        }),
      ).toBe(false);
      expect(
        yield* passes("server.reportClientActivity", {
          scopes: [{ type: "vcs-status", cwd: project }],
        }),
      ).toBe(true);
      expect(
        yield* passes("server.reportClientActivity", {
          scopes: [
            { type: "vcs-status", cwd: project },
            { type: "git-refs", cwd: home },
          ],
        }),
      ).toBe(false);
    }),
  );

  it.effect("serves media only from a known root", () =>
    Effect.gen(function* () {
      const { project, home, passes, path } = yield* setup;
      const media = (filePath: string, threadId = "thread-1") =>
        passes("assets.createUrl", {
          resource: { _tag: "media-file", threadId, path: filePath },
        });
      expect(yield* media("src/index.ts")).toBe(true);
      expect(yield* media(path.join(project, "src", "index.ts"))).toBe(true);
      expect(yield* media(path.join(home, "fake-key"))).toBe(false);
      expect(yield* media("leaves")).toBe(false);
      expect(yield* media("../home/fake-key")).toBe(false);
      expect(yield* media("src/index.ts", "unknown-thread")).toBe(false);
      expect(
        yield* passes("assets.createUrl", {
          resource: { _tag: "draft-workspace-file", cwd: home, path: "fake-key" },
        }),
      ).toBe(false);
      expect(
        yield* passes("assets.createUrl", {
          resource: { _tag: "draft-workspace-file", cwd: project, path: "src/index.ts" },
        }),
      ).toBe(true);
      expect(
        yield* passes("assets.createUrl", {
          resource: { _tag: "native-app-icon", app: { _tag: "app-path", path: "/Applications" } },
        }),
      ).toBe(false);
      expect(
        yield* passes("assets.createUrl", { resource: { _tag: "attachment", attachmentId: "a" } }),
      ).toBe(true);
    }),
  );

  it.effect("accepts only a known root as a thread folder", () =>
    Effect.gen(function* () {
      const { project, home, passes } = yield* setup;
      const create = (worktreePath: string) =>
        passes("orchestration.dispatchCommand", { type: "thread.create", worktreePath });
      expect(yield* create(project)).toBe(true);
      expect(yield* create(home)).toBe(false);
      expect(
        yield* passes("orchestration.dispatchCommand", {
          type: "thread.metadata.update",
          worktreePath: home,
        }),
      ).toBe(false);
      const launch = (workspaceStrategy: unknown) =>
        passes("orchestration.launchThread", { workspaceStrategy });
      expect(yield* launch({ type: "root" })).toBe(true);
      expect(yield* launch({ type: "existing_worktree", worktreePath: project })).toBe(true);
      expect(yield* launch({ type: "existing_worktree", worktreePath: home })).toBe(false);
      expect(yield* launch({ type: "worktree", repositories: [{ path: home }] })).toBe(false);
      expect(
        yield* passes("orchestration.launchThread", {
          workspaceStrategy: { type: "root" },
          hostOptions: {},
        }),
      ).toBe(false);
      expect(yield* passes("server.listTextGeneratorModels", {})).toBe(true);
      expect(
        yield* passes("server.listTextGeneratorModels", { config: { baseUrl: "http://x" } }),
      ).toBe(false);
    }),
  );
});
