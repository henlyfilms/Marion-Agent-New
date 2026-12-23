import { spawn } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isPhoneValue, type PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { MailboxStore } from "../../backend/mailbox-store";
import { realFiles } from "../../backend/real-files";
import type { PhoneLocalChannel } from "../phone-access/phone-server";
import { SSH, shellCommand, sshArguments } from "./ssh";

const { createWriteStream } = realFiles;
const { mkdir, readdir, rm, stat } = realFiles.promises;

const OPENED_FILE_LIMIT = 2 * 1024 * 1024 * 1024;
const SILENCE_LIMIT_MS = 60_000;
const KEEP_OPENED_FILES_MS = 7 * 24 * 60 * 60_000;

export const FILE_CHANNEL = "computer-link:file";

export type LinkedFileRequest =
  | { kind: "attachment"; id: string }
  | { kind: "shared"; path: string }
  | { kind: "workspace"; agentId: string; path: string };

export interface LinkedFile {
  path: string;
  name: string;
}

export function linkedFileChannel(
  service: Pick<AgentService, "resolveSharedFile" | "resolveLocalWorkspaceFile">,
  mailbox: Pick<MailboxStore, "resolveAttachment">,
): PhoneLocalChannel {
  return async (payload): Promise<LinkedFile> => {
    if (!isDynamicRecord(payload)) throw new Error("A file needs a name.");
    const { kind, id, path, agentId } = payload;
    if (kind === "attachment" && typeof id === "string") {
      const attachment = await runCauseEffect(mailbox.resolveAttachment(id));
      if (!attachment) throw new Error(sourceText("error.attachment.unavailable"));
      return { path: attachment.path, name: attachment.name };
    }
    if (kind === "shared" && typeof path === "string") {
      const file = await runCauseEffect(service.resolveSharedFile(path, { followLinks: true }));
      return { path: file.path, name: file.name };
    }
    if (kind === "workspace" && typeof path === "string" && typeof agentId === "string") {
      const file = await runCauseEffect(service.resolveLocalWorkspaceFile(agentId, path));
      return { path: file.path, name: file.name };
    }
    throw new Error("This kind of file is not known.");
  };
}

function watchedBytes(limit: number): Transform {
  let size = 0;
  let silence: NodeJS.Timeout | undefined;
  const watch = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      silence?.refresh();
      size += chunk.length;
      if (size > limit) done(new Error(sourceText("error.attachment.fileTooLarge")));
      else done(null, chunk);
    },
    destroy(error, done) {
      clearTimeout(silence);
      done(error);
    },
  });
  silence = setTimeout(() => watch.destroy(new Error(sourceText("error.attachment.unavailable"))), SILENCE_LIMIT_MS);
  return watch;
}

export async function removeOldFiles(folder: string): Promise<void> {
  const oldest = Date.now() - KEEP_OPENED_FILES_MS;
  for (const name of await readdir(folder).catch(() => [])) {
    const path = join(folder, name);
    if ((await stat(path)).mtimeMs < oldest) await rm(path, { recursive: true, force: true });
  }
}

export async function fetchLinkedFile(options: {
  host: string;
  call: (channel: string, payload: PhoneValue) => Promise<PhoneValue>;
  request: LinkedFileRequest;
  folder: string;
  limit?: number;
}): Promise<LinkedFile> {
  const { host, call, request, folder, limit = OPENED_FILE_LIMIT } = options;
  if (!isPhoneValue(request)) throw new Error("This file cannot be asked for.");
  const found = await call(FILE_CHANNEL, request);
  if (!isDynamicRecord(found) || typeof found.path !== "string" || typeof found.name !== "string")
    throw new Error("The other computer sent a file that is not valid.");
  const name = basename(found.name) || "file";
  const target = join(folder, name);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const remote = `cat -- "$(printf %s ${Buffer.from(found.path).toString("base64")} | base64 -d)"`;
  const ssh = spawn(SSH, sshArguments(host, shellCommand(remote)), { stdio: ["ignore", "pipe", "ignore"] });
  const ended = new Promise<void>((resolveEnd, reject) => {
    ssh.once("error", reject);
    ssh.once("close", (code) =>
      code === 0 ? resolveEnd() : reject(new Error(sourceText("error.attachment.unavailable"))),
    );
  });
  try {
    await Promise.all([pipeline(ssh.stdout, watchedBytes(limit), createWriteStream(target, { mode: 0o600 })), ended]);
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  } finally {
    ssh.kill();
  }
  return { path: target, name };
}
