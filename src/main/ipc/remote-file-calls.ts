import { readFile } from "node:fs/promises";
import { ATTACHMENT_LIMITS } from "@marion/contracts/input-limits";
import { IPC_ENDPOINTS, type VaultSecretRequest } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { clipboard } from "electron";
import type { ComputersService } from "../computers/computers-service";
import { decodeVaultSecretRequest } from "../vault-inputs";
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
  const { agentAttachments, vault } = IPC_ENDPOINTS;
  const copySecret = async (computerId: string, { id, field }: VaultSecretRequest): Promise<PhoneValue> => {
    const secret = await computers.call(computerId, vault.reveal.channel, { id, field });
    if (typeof secret !== "string") throw new Error("The other computer sent a value that cannot be copied.");
    clipboard.writeText(secret);
    return undefined;
  };
  return new Map<string, (computerId: string, payload: unknown) => Promise<PhoneValue>>([
    [vault.copy.channel, async (computerId, payload) => copySecret(computerId, decodeVaultSecretRequest(payload))],
    [
      vault.hostCopy.channel,
      async (computerId, payload) => copySecret(computerId, agentRequest(decodeVaultSecretRequest)(payload).payload),
    ],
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
          readFile((await computers.file(computerId, { kind: "attachment", id }, ATTACHMENT_LIMITS.fileBytes)).path),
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
