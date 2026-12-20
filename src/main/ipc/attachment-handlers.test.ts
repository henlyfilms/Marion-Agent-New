import { IPC_ENDPOINTS, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { translateFor } from "@marion/i18n";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { attachmentIpcHandlers } from "./attachment-handlers";

const { shell, registrations } = vi.hoisted(() => ({
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
  registrations: new Map<string, (event: unknown, payload: unknown) => unknown>(),
}));

vi.mock("electron", () => ({
  app: { isPackaged: true },
  shell,
  ipcMain: {
    handle(channel: string, listener: (event: unknown, payload: unknown) => unknown) {
      registrations.set(channel, listener);
    },
  },
}));

describe("workspace file actions", () => {
  it.each(["run.command", "install.sh", "Script.scpt", "App.app", "Image.dmg"])(
    "reveals %s without launching it",
    async (name) => {
      const path = `/workspace/${name}`;
      const handlers = attachmentIpcHandlers({
        service: {
          resolveLocalWorkspaceFile: () => Effect.succeed({ path, name, insideWorkspace: true, size: 1 }),
          prepareAttachments: vi.fn(),
          prepareImportedAttachments: vi.fn(),
          discardDraftAttachment: vi.fn(),
          resolveSharedFile: vi.fn(),
          listLocalWorkspaceDirectory: vi.fn(),
        },
        mailbox: { resolveAttachment: vi.fn() },
        getMainWindow: () => null,
        translate: translateFor("en"),
      });
      const channel = IPC_ENDPOINTS.agentAttachments.openWorkspaceFile.channel;
      handlers.agentAttachments.openWorkspaceFile(channel);
      await registrations.get(channel)?.(
        { senderFrame: { url: "marion-app://app/index.html" } },
        { serverId: LOCAL_SERVER_ID, payload: { agentId: "agent", path, action: "open" } },
      );
      expect(shell.showItemInFolder).toHaveBeenCalledWith(path);
      expect(shell.openPath).not.toHaveBeenCalled();
    },
  );
});
