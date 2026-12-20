import { isAbsolute, resolve } from "node:path";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { isPathInside } from "../path-containment";
import { getArray, getRecord, getString, isRecord } from "../protocol";
import {
  REPORTER_BUILD_GUARD_REASON,
  reporterCommandRefusal,
  reporterEditRefusal,
  reporterGuardApplies,
} from "./reporter-build-guard";
import { shellQuoted } from "./shell-effects";

type CodexRefusalResult =
  | { readonly decision: "decline" }
  | { readonly decision: { readonly denied: { readonly rejection: string } } }
  | { readonly permissions: Readonly<Record<string, never>>; readonly scope: "turn" };

export interface CodexReporterRefusal {
  readonly threadId: string;
  readonly turnId: string | null;
  readonly repository: string;
  readonly result: CodexRefusalResult;
}

export const CODEX_AGENT_PARAM = "marionAgentId";

interface GuardedThread {
  readonly cwd: string;
  readonly agentId: string | null;
}

const COMMAND_METHODS: ReadonlySet<string> = new Set(["item/commandExecution/requestApproval", "execCommandApproval"]);
const GUARDED_METHODS: ReadonlySet<string> = new Set([
  ...COMMAND_METHODS,
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
  "applyPatchApproval",
]);

export class CodexReporterGuard {
  readonly #folders = new Map<string, GuardedThread>();
  readonly #changes = new Map<string, Map<string, string[]>>();

  noteRequest(method: string, params: unknown, result: unknown): void {
    const cwd = getString(params, "cwd");
    if (cwd === null) return;
    const threadId =
      method === "thread/start" ? getString(getRecord(result, "thread"), "id") : getString(params, "threadId");
    if (threadId === null) return;
    const previous = this.#folders.get(threadId);
    this.#folders.set(threadId, {
      cwd: method === "turn/start" && previous ? previous.cwd : cwd,
      agentId: getString(params, CODEX_AGENT_PARAM) ?? previous?.agentId ?? null,
    });
  }

  turnParams(threadId: string, params: DynamicRecord): DynamicRecord {
    const thread = this.#folders.get(threadId);
    if (
      thread?.agentId &&
      params.approvalPolicy === "never" &&
      getString(params.sandboxPolicy, "type") === "dangerFullAccess"
    )
      return { ...params, approvalPolicy: "untrusted" };
    return sandboxedTurnParams(params);
  }

  noteNotification(method: string, params: unknown): void {
    const threadId = getString(params, "threadId");
    if (threadId === null) return;
    if (method === "turn/completed") {
      this.#changes.delete(threadId);
      return;
    }
    if (method !== "item/started" && method !== "item/completed") return;
    const item = getRecord(params, "item");
    const itemId = getString(item, "id");
    if (item?.type !== "fileChange" || itemId === null) return;
    if (method === "item/completed") {
      this.#changes.get(threadId)?.delete(itemId);
      return;
    }
    const paths = getArray(item, "changes").flatMap((change) => {
      const path = getString(change, "path");
      return path === null ? [] : [path];
    });
    const changes = this.#changes.get(threadId) ?? new Map<string, string[]>();
    changes.set(itemId, paths);
    this.#changes.set(threadId, changes);
  }

  forgetThread(threadId: string): void {
    this.#folders.delete(threadId);
    this.#changes.delete(threadId);
  }

  clear(): void {
    this.#folders.clear();
    this.#changes.clear();
  }

  refusal(
    method: string,
    params: unknown,
    parentOf: (threadId: string) => string | undefined,
  ): CodexReporterRefusal | null {
    if (!GUARDED_METHODS.has(method) || !isRecord(params)) return null;
    const threadId = getString(params, "threadId") ?? getString(params, "conversationId");
    if (threadId === null) return null;
    const thread = this.#folderOf(threadId, parentOf);
    if (thread === null) return null;
    const repository = COMMAND_METHODS.has(method)
      ? commandRefusal(thread, params)
      : method === "item/permissions/requestApproval"
        ? writeGrantOutsideWorkspace(thread, this.#targetPaths(method, params, threadId))
        : reporterEditRefusal(thread, thread.cwd, this.#targetPaths(method, params, threadId));
    if (repository === null) return null;
    return { threadId, turnId: getString(params, "turnId"), repository, result: refusalResult(method) };
  }

  reporterChangePaths(method: string, params: unknown, parentOf: (threadId: string) => string | undefined): string[] {
    if (method !== "item/fileChange/requestApproval") return [];
    const threadId = getString(params, "threadId");
    const thread = threadId === null ? null : this.#folderOf(threadId, parentOf);
    if (threadId === null || thread === null || !reporterGuardApplies(thread)) return [];
    return this.#targetPaths(method, params, threadId).map((path) =>
      isAbsolute(path) ? path : resolve(thread.cwd, path),
    );
  }

  #folderOf(threadId: string, parentOf: (threadId: string) => string | undefined): GuardedThread | null {
    const seen = new Set<string>();
    for (let current: string | undefined = threadId; current !== undefined; current = parentOf(current)) {
      if (seen.has(current)) return null;
      seen.add(current);
      const thread = this.#folders.get(current);
      if (thread !== undefined) return thread;
    }
    return null;
  }

  #targetPaths(method: string, params: unknown, threadId: string): string[] {
    if (method === "item/permissions/requestApproval")
      return getArray(getRecord(getRecord(params, "permissions"), "fileSystem"), "write").filter(isString);
    if (method === "applyPatchApproval") return Object.keys(getRecord(params, "fileChanges") ?? {});
    const itemId = getString(params, "itemId");
    const grantRoot = getString(params, "grantRoot");
    return [
      ...((itemId === null ? undefined : this.#changes.get(threadId)?.get(itemId)) ?? []),
      ...(grantRoot === null ? [] : [grantRoot]),
    ];
  }
}

function sandboxedTurnParams(params: DynamicRecord): DynamicRecord {
  if (!Array.isArray(params.runtimeWorkspaceRoots)) return params;
  const policy = getRecord(params, "sandboxPolicy");
  if (policy?.type !== "workspaceWrite") return params;
  const writable = getArray(policy, "writableRoots").filter(isString);
  const roots = params.runtimeWorkspaceRoots.filter(
    (root) => isString(root) && writable.some((folder) => isPathInside(folder, root)),
  );
  return roots.length === params.runtimeWorkspaceRoots.length ? params : { ...params, runtimeWorkspaceRoots: roots };
}

function commandRefusal(thread: GuardedThread, params: DynamicRecord): string | null {
  const command =
    getString(params, "command") ?? getArray(params, "command").filter(isString).map(shellQuoted).join(" ");
  if (command === "") return null;
  return reporterCommandRefusal(thread, command, getString(params, "cwd") ?? thread.cwd, thread.cwd, "unsandboxed");
}

function writeGrantOutsideWorkspace(thread: GuardedThread, paths: readonly string[]): string | null {
  if (!reporterGuardApplies(thread)) return null;
  const { cwd } = thread;
  return paths.find((path) => !isPathInside(cwd, isAbsolute(path) ? resolve(path) : resolve(cwd, path))) ?? null;
}

function refusalResult(method: string): CodexRefusalResult {
  if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
  if (method === "applyPatchApproval" || method === "execCommandApproval")
    return { decision: { denied: { rejection: REPORTER_BUILD_GUARD_REASON } } };
  return { decision: "decline" };
}
