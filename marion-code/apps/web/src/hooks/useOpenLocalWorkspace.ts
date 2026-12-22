import { squashAtomCommandFailure } from "@marion-code/client-runtime/state/runtime";
import {
  findProjectByPath,
  inferProjectTitleFromPath,
} from "@marion-code/client-runtime/state/projects";
import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import { useAtomValue } from "@effect/atom-react";
import type {
  DesktopAppActivationRequest,
  EnvironmentId,
  ScopedProjectRef,
  ScopedThreadRef,
  ThreadId,
} from "@marion-code/contracts";
import { useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { handleDesktopAppActivationRequest } from "../desktopAppActivation";
import { m } from "../i18n/messages";
import { newProjectId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  readProjects,
  readThreadShell,
  waitForProject,
  waitForThreadShell,
} from "../state/entities";
import { useEnvironment } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { projectEnvironment } from "../state/projects";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { environmentThreadStateAtom } from "../state/threads";
import { waitForAtomValue } from "../state/waitForAtomValue";
import { buildThreadRouteParams } from "../threadRoutes";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { reportProjectFailure } from "./useProjectGroupUpdate";
import { useNewThreadHandler } from "./useHandleNewThread";
import {
  openExistingThreadInProject,
  type ThreadAvailability,
  type UnarchiveThread,
} from "./openExistingThread";

const THREAD_LOOKUP_TIMEOUT_MS = 8_000;

async function lookupThread(threadRef: ScopedThreadRef): Promise<ThreadAvailability | null> {
  let found: ThreadAvailability | null = null;
  await waitForAtomValue({
    registry: appAtomRegistry,
    atom: environmentThreadStateAtom(threadRef.environmentId, threadRef.threadId),
    predicate: (result) => {
      if (!AsyncResult.isSuccess(result)) return AsyncResult.isFailure(result);
      const thread = Option.getOrNull(result.value.data)?.thread ?? null;
      if (thread !== null) {
        found = thread;
        return true;
      }
      return result.value.status === "deleted" || Option.isSome(result.value.error);
    },
    timeoutMs: THREAD_LOOKUP_TIMEOUT_MS,
  });
  return found;
}

function findLocalProject(environmentId: EnvironmentId, workspaceRoot: string) {
  return (
    findProjectByPath(
      readProjects().filter((project) => project.environmentId === environmentId),
      workspaceRoot,
    ) ?? null
  );
}

/**
 * Opens a folder on this computer as a project in this computer's environment: an
 * existing project opens (and unarchives), a new one is added. Used by `t3 <dir>`
 * activations and folders dropped on the sidebar. `ready` is false until that
 * environment's projects have loaded, so a known folder is not added twice.
 * `openExistingThread` opens the same project and then one thread of it. A thread the client
 * does not know yet shows the project's draft while it waits for the thread to appear.
 */
export function useOpenLocalWorkspace() {
  const localEnvironment = useEnvironment(useAtomValue(localEnvironmentIdAtom));
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    label: "project unarchive",
  });
  const openThread = useNewThreadHandler();
  const router = useRouter();
  const shellHasSnapshot = useEnvironmentShellHasSnapshot(localEnvironment?.environmentId ?? null);
  const ready =
    localEnvironment?.connection.phase === "connected" &&
    localEnvironment.serverConfig !== null &&
    shellHasSnapshot;

  const openProjectDraft = (projectRef: ScopedProjectRef) => {
    const project = readProjects().find(
      (candidate) =>
        candidate.environmentId === projectRef.environmentId &&
        candidate.id === projectRef.projectId,
    );
    if (project?.archivedAt != null) {
      void updateProject({
        environmentId: projectRef.environmentId,
        input: { projectId: projectRef.projectId, archived: false },
      }).then((result) => reportProjectFailure(m(msg("Failed to unarchive project")), result));
    }
    return openThread(projectRef);
  };

  const openWith = (
    request: DesktopAppActivationRequest,
    openProjectThread: (
      projectRef: ScopedProjectRef,
    ) => Promise<{ readonly threadId: ThreadId } | null>,
  ) =>
    handleDesktopAppActivationRequest(request, {
      getTarget: () => {
        if (
          localEnvironment?.connection.phase !== "connected" ||
          localEnvironment.serverConfig === null
        ) {
          return null;
        }
        return {
          environmentId: localEnvironment.environmentId,
          platform: localEnvironment.serverConfig.environment.platform.os,
        };
      },
      findProject: findLocalProject,
      createProject: async (environmentId, workspaceRoot) => {
        const projectId = newProjectId();
        const result = await createProject({
          environmentId,
          input: {
            projectId,
            title: inferProjectTitleFromPath(workspaceRoot),
            workspaceRoot,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        });
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          throw error instanceof Error
            ? error
            : new Error(m(msg("Marion Code could not add the project.")));
        }
        return projectId;
      },
      waitForProject: async (projectRef) => {
        await waitForProject(projectRef);
      },
      openThread: openProjectThread,
    });

  const open = (request: DesktopAppActivationRequest) => openWith(request, openProjectDraft);

  const openExistingThread = async (
    request: DesktopAppActivationRequest,
    threadId: ThreadId,
    unarchiveThread?: UnarchiveThread,
  ) => {
    // The server can add the project together with the thread. Wait for the thread, so this
    // client does not try to add the same project again.
    const environmentId = localEnvironment?.environmentId;
    if (
      environmentId !== undefined &&
      findLocalProject(environmentId, request.workspaceRoot) === null
    ) {
      await waitForThreadShell(scopeThreadRef(environmentId, threadId), THREAD_LOOKUP_TIMEOUT_MS);
    }
    return openWith(request, (projectRef) =>
      openExistingThreadInProject(projectRef, scopeThreadRef(projectRef.environmentId, threadId), {
        readShell: readThreadShell,
        lookupThread,
        waitForShell: async (threadRef, timeoutMs) =>
          (await waitForThreadShell(threadRef, timeoutMs)) ? readThreadShell(threadRef) : null,
        navigateToThread: async (threadRef) => {
          await router.navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
        },
        openProjectDraft,
        unarchiveThread,
      }),
    );
  };

  return { ready, open, openExistingThread };
}
