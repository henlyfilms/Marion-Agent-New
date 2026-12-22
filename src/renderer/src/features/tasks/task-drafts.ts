import type { DraftAttachment } from "@marion/contracts/ipc";
import { createStore } from "solid-js";

interface TaskDraft {
  text: string;
  files: DraftAttachment[];
}

const NO_FILES: DraftAttachment[] = [];
const [drafts, setDrafts] = createStore<Record<string, TaskDraft>>({});

function draftKey(serverId: string, owner: string): string {
  return `${serverId}\n${owner}`;
}

export function taskDraftText(serverId: string, owner: string): string {
  return drafts[draftKey(serverId, owner)]?.text ?? "";
}

export function taskDraftFiles(serverId: string, owner: string): DraftAttachment[] {
  return drafts[draftKey(serverId, owner)]?.files ?? NO_FILES;
}

export function changeTaskDraft(serverId: string, owner: string, change: (draft: TaskDraft) => void): void {
  setDrafts((all) => {
    const key = draftKey(serverId, owner);
    all[key] ??= { text: "", files: [] };
    change(all[key]);
    if (!all[key].text && all[key].files.length === 0) delete all[key];
  });
}
