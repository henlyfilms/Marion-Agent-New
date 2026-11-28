import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fillWorkflowFileExport,
  parseWorkflowFolderAction,
  type WorkflowFileHostExport,
  type WorkflowFileSaveResult,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { app, type BrowserWindow, dialog, type SaveDialogOptions } from "electron";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { WorkflowsHandle } from "../../backend/workflows/workflows";
import type { WorkflowGitHubDirectory } from "../github-rest";
import type { HostEventsService } from "../host-events-service";
import type { WorkflowFileExporter } from "../workflow-file-export";
import type { WorkflowFoldersService } from "../workflow-folders-service";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import {
  parseCreateWorkflow,
  parseDecideWorkflowStep,
  parseRenameWorkflow,
  parseRetryWorkflowStep,
  parseRunWorkflowStep,
  parseSaveWorkflowGraph,
  parseSetWorkflowPaused,
  parseStartWorkflowRun,
  parseWorkflowDraftId,
  parseWorkflowGitHubLastEvent,
  parseWorkflowGitHubRepository,
  parseWorkflowId,
  parseWorkflowMediaPrice,
  parseWorkflowRunId,
  parseWorkflowRuns,
  parseWorkflowStepId,
  parseWorkflowTrigger,
  parseWorkflowVersion,
} from "./workflow-inputs";

interface WorkflowIpcDependencies {
  workflows: WorkflowsHandle;
  events: Pick<HostEventsService, "rotateWorkflowSecret">;
  github: WorkflowGitHubDirectory;
  workflowFolders: Pick<WorkflowFoldersService, "read" | "change">;
  workflowFiles: WorkflowFileExporter;
  getMainWindow: () => BrowserWindow | null;
  translate: AppTranslate;
}

export function workflowIpcHandlers({
  workflows,
  events,
  github,
  workflowFolders,
  workflowFiles,
  getMainWindow,
  translate,
}: WorkflowIpcDependencies): Pick<IpcGroupHandlers, "workflows"> {
  async function chooseExportPath(name: string): Promise<string | null> {
    const mainWindow = getMainWindow();
    const options: SaveDialogOptions = {
      title: translate("dialog.saveWorkflow"),
      defaultPath: join(app.getPath("downloads"), name),
      filters: [{ name: translate("dialog.filter.workflow"), extensions: ["json"] }],
      showsTagField: false,
    };
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  }
  async function saveExport(
    source: WorkflowFileHostExport,
    bytes: (fileId: string) => Promise<Uint8Array | null>,
  ): Promise<WorkflowFileSaveResult> {
    const filled = await fillWorkflowFileExport(source, bytes);
    if (!filled.ok) return { saved: false, problem: filled.problem };
    const path = await chooseExportPath(filled.name);
    if (!path) return { saved: false, problem: null };
    await writeFile(path, filled.text, "utf8");
    return { saved: true, problem: null };
  }
  return {
    workflows: {
      list: scopedQueryHandler(() => runCauseEffect(workflows.list())),
      get: scopedHandler(parseWorkflowId, (id) => runCauseEffect(workflows.get(id))),
      create: scopedHandler(parseCreateWorkflow, (input) => runCauseEffect(workflows.create(input))),
      rename: scopedHandler(parseRenameWorkflow, (input) => runCauseEffect(workflows.rename(input))),
      setPaused: scopedHandler(parseSetWorkflowPaused, (input) => runCauseEffect(workflows.setPaused(input))),
      exportFile: scopedHandler(parseWorkflowId, async (workflowId) => {
        const detail = await runCauseEffect(workflows.get(workflowId));
        return saveExport(await runCauseEffect(workflowFiles.source(detail)), (fileId) =>
          runCauseEffect(workflowFiles.bytes(fileId)),
        );
      }),
      delete: scopedHandler(parseWorkflowId, (id) => runCauseEffect(workflows.remove(id))),
      saveGraph: scopedHandler(parseSaveWorkflowGraph, (input) => runCauseEffect(workflows.saveGraph(input))),
      versions: scopedHandler(parseWorkflowId, (id) => runCauseEffect(workflows.versions(id))),
      versionGraph: scopedHandler(parseWorkflowVersion, (input) => runCauseEffect(workflows.versionGraph(input))),
      restoreVersion: scopedHandler(parseWorkflowVersion, (input) => runCauseEffect(workflows.restoreVersion(input))),
      startRun: scopedHandler(parseStartWorkflowRun, (input) => runCauseEffect(workflows.startRun(input))),
      runStep: scopedHandler(parseRunWorkflowStep, (input) => runCauseEffect(workflows.runStep(input))),
      stopStep: scopedHandler(parseWorkflowStepId, (id) => runCauseEffect(workflows.stopStep(id))),
      stopRun: scopedHandler(parseWorkflowRunId, (id) => runCauseEffect(workflows.stopRun(id))),
      retryStep: scopedHandler(parseRetryWorkflowStep, (input) => runCauseEffect(workflows.retryStep(input))),
      decide: scopedHandler(parseDecideWorkflowStep, (input) => runCauseEffect(workflows.decide(input))),
      runs: scopedHandler(parseWorkflowRuns, (input) => runCauseEffect(workflows.runs(input))),
      run: scopedHandler(parseWorkflowRunId, (id) => runCauseEffect(workflows.run(id))),
      stepSettings: scopedHandler(parseWorkflowStepId, (stepId) => runCauseEffect(workflows.stepSettings(stepId))),
      rotateWebhookSecret: scopedHandler(parseWorkflowTrigger, (input) =>
        runCauseEffect(events.rotateWorkflowSecret(input)),
      ),
      githubCatalog: scopedQueryHandler(() => runCauseEffect(github.catalog())),
      githubOptions: scopedHandler(parseWorkflowGitHubRepository, (input) =>
        runCauseEffect(github.options(input.repository)),
      ),
      githubHistory: scopedHandler(parseWorkflowId, (id) => runCauseEffect(workflows.githubHistory(id))),
      githubRunLastEvent: scopedHandler(parseWorkflowGitHubLastEvent, (input) =>
        runCauseEffect(workflows.githubLastEvent(input)),
      ),
      keepPicture: scopedHandler(parseWorkflowDraftId, (draftId) => runCauseEffect(workflows.keepPicture(draftId))),
      mediaProviders: scopedQueryHandler(() => workflows.mediaProviders()),
      mediaCredits: scopedQueryHandler(() => runCauseEffect(workflows.mediaCredits())),
      mediaCatalog: scopedQueryHandler(() => runCauseEffect(workflows.mediaCatalog())),
      mediaPrice: scopedHandler(parseWorkflowMediaPrice, (input) => runCauseEffect(workflows.mediaPrice(input))),
      folders: scopedQueryHandler(() => runCauseEffect(workflowFolders.read())),
      folderAction: scopedHandler(parseWorkflowFolderAction, (action) =>
        runCauseEffect(workflowFolders.change(action)),
      ),
    },
  };
}
