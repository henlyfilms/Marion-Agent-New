import type { ScopedProjectRef, ScopedThreadRef, ThreadId } from "@marion-code/contracts";

export const LATE_THREAD_WAIT_MS = 10_000;
export const LISTED_THREAD_WAIT_MS = 2_000;

export interface ThreadAvailability {
  readonly deletedAt: unknown;
  readonly archivedAt?: unknown;
}

export const threadIsOpenable = (thread: ThreadAvailability): boolean =>
  thread.deletedAt == null && thread.archivedAt == null;

export interface OpenExistingThreadDependencies {
  readonly readShell: (threadRef: ScopedThreadRef) => ThreadAvailability | null;
  readonly lookupThread: (threadRef: ScopedThreadRef) => Promise<ThreadAvailability | null>;
  readonly waitForShell: (
    threadRef: ScopedThreadRef,
    timeoutMs: number,
  ) => Promise<ThreadAvailability | null>;
  readonly navigateToThread: (threadRef: ScopedThreadRef) => Promise<void>;
  readonly openProjectDraft: (
    projectRef: ScopedProjectRef,
  ) => Promise<{ readonly threadId: ThreadId } | null>;
  readonly unarchiveThread?: UnarchiveThread | undefined;
}

export type UnarchiveThread = (threadRef: ScopedThreadRef) => Promise<boolean>;

const threadIsArchived = (thread: ThreadAvailability | null): boolean =>
  thread !== null && thread.deletedAt == null && thread.archivedAt != null;

function firstOpenable(
  candidates: ReadonlyArray<Promise<ThreadAvailability | null>>,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let pending = candidates.length;
    for (const candidate of candidates) {
      candidate.then((thread) => {
        if (thread !== null && threadIsOpenable(thread)) {
          resolve(true);
          return;
        }
        pending -= 1;
        if (pending === 0) resolve(false);
      }, reject);
    }
  });
}

export async function openExistingThreadInProject(
  projectRef: ScopedProjectRef,
  threadRef: ScopedThreadRef,
  dependencies: OpenExistingThreadDependencies,
): Promise<{ readonly threadId: ThreadId } | null> {
  const known = dependencies.readShell(threadRef);
  const { unarchiveThread } = dependencies;
  const isArchived = async () => {
    if (known !== null) return threadIsArchived(known);
    const found = await dependencies.lookupThread(threadRef);
    if (found === null || found.deletedAt != null || threadIsArchived(found)) {
      return threadIsArchived(found);
    }
    // The lookup can be older than the archive. The list soon has a thread that is not archived.
    return (await dependencies.waitForShell(threadRef, LISTED_THREAD_WAIT_MS)) === null;
  };
  if (unarchiveThread !== undefined && (await isArchived())) {
    if (!(await unarchiveThread(threadRef))) return null;
    await dependencies.waitForShell(threadRef, LATE_THREAD_WAIT_MS);
    await dependencies.navigateToThread(threadRef);
    return { threadId: threadRef.threadId };
  }
  if (known !== null) {
    if (!threadIsOpenable(known)) return dependencies.openProjectDraft(projectRef);
    await dependencies.navigateToThread(threadRef);
    return { threadId: threadRef.threadId };
  }
  const draft = await dependencies.openProjectDraft(projectRef);
  const appeared = await firstOpenable([
    dependencies.lookupThread(threadRef),
    dependencies.waitForShell(threadRef, LATE_THREAD_WAIT_MS),
  ]);
  if (!appeared) return draft;
  await dependencies.navigateToThread(threadRef);
  return { threadId: threadRef.threadId };
}
