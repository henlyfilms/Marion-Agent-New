import { readFile } from "node:fs/promises";
import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import type { ComputersService } from "../computers/computers-service";
import {
  agentRequest,
  parseChooseAttachments,
  parseDownloadAttachments,
  parseOpenAttachment,
  parseOpenSharedFile,
  parseOpenWorkspaceFile,
} from "./agent-inputs";
import {
  type AttachmentIpcDependencies,
  chooseAttachmentPaths,
  deliverLocalFile,
  openOrRevealPath,
  saveAttachments,
} from "./attachment-handlers";

export type RemoteFileCalls = ReadonlyMap<string, (computerId: string, payload: unknown) => Promise<PhoneValue>>;

type Dependencies = Pick<AttachmentIpcDependencies, "getMainWindow" | "translate"> & {
  computers: Pick<ComputersService, "call" | "file">;
};

export function remoteFileCalls({ computers, ...desktop }: Dependencies): RemoteFileCalls {
  const { agentAttachments } = IPC_ENDPOINTS;
  return new Map<string, (computerId: string, payload: unknown) => Promise<PhoneValue>>([
    [
      agentAttachments.openAttachment.channel,
      async (computerId, payload) => {
        const { attachmentId, action } = agentRequest(parseOpenAttachment)(payload).payload;
        const file = await computers.file(computerId, { kind: "attachment", id: attachmentId });
        await deliverLocalFile(desktop, file.path, file.name, action, () => openOrRevealPath(file.path));
      },
    ],
    [
      agentAttachments.openSharedFile.channel,
      async (computerId, payload) => {
        const { path, action } = agentRequest(parseOpenSharedFile)(payload).payload;
        const file = await computers.file(computerId, { kind: "shared", path });
        await deliverLocalFile(desktop, file.path, file.name, action, () => openOrRevealPath(file.path));
      },
    ],
    [
      agentAttachments.openWorkspaceFile.channel,
      async (computerId, payload) => {
        const { agentId, path, action } = agentRequest(parseOpenWorkspaceFile)(payload).payload;
        const file = await computers.file(computerId, { kind: "workspace", agentId, path });
        await deliverLocalFile(desktop, file.path, file.name, action, () => openOrRevealPath(file.path));
      },
    ],
    [
      agentAttachments.downloadAttachments.channel,
      async (computerId, payload) => {
        const input = agentRequest(parseDownloadAttachments)(payload).payload;
        await saveAttachments(desktop, input, async ({ id }) =>
          readFile((await computers.file(computerId, { kind: "attachment", id })).path),
        );
      },
    ],
    [
      agentAttachments.chooseAttachments.channel,
      async (computerId, payload) => {
        const { serverId, payload: input } = agentRequest(parseChooseAttachments)(payload);
        const files = await chooseAttachmentPaths(desktop, input.filter);
        if (files.length === 0) return [];
        const request = { serverId, payload: files.map(({ name, mimeType, bytes }) => ({ name, mimeType, bytes })) };
        return computers.call(computerId, agentAttachments.importAttachmentData.channel, request);
      },
    ],
  ]);
}
