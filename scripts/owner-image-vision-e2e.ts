import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { AGENT_PROVIDERS, type AgentSummary, defaultProviderModel } from "@marion/contracts/ipc";
import { isString } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { privateChatRefusal } from "../src/backend/agent/private-chat-guard";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { ClaudeCliInfo } from "../src/backend/cli";
import {
  type AppServerNotification,
  type AppServerRequest,
  isRecord,
  type RequestId,
  type ResponseDecoder,
} from "../src/backend/protocol";
import { providerSync } from "../src/backend/provider-client-effects";
import type { ReadProviderHistory } from "../src/backend/provider-history";

const OUT = resolve(import.meta.dirname, "../.marion-build/owner-image-vision-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-owner-image-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const claudeConfig = join(home, ".claude");
const projectsDir = join(claudeConfig, "projects", "stand-in");
const claudeExecutable = join(root, "claude");
const logPath = join(root, "stand-in.jsonl");
const CLAUDE_MODEL = defaultProviderModel("claude");
const MARKER = [0x2f, 0x6f, 0xed] as const;

process.env.HOME = home;
process.env.MARION_CLAUDE_PATH = claudeExecutable;
process.env.CLAUDE_CONFIG_DIR = claudeConfig;
mkdirSync(projectsDir, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

function markerPng(size: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  const row = Buffer.from([0, ...Array.from({ length: size }, () => [...MARKER]).flat()]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function firstPixel(png: Buffer): number[] {
  let offset = 8;
  const data: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") data.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

const STAND_IN_CLAUDE = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.329 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const transcript = join(${JSON.stringify(projectsDir)}, sessionId + ".jsonl");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
let parentUuid = null;
const save = (entry) => {
  fs.appendFileSync(transcript, JSON.stringify({ ...entry, parentUuid, sessionId, timestamp: new Date().toISOString(), isSidechain: false }) + "\\n");
  parentUuid = entry.uuid;
};
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId });
const turn = (message) => {
  fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ content: message.message.content }) + "\\n");
  save({ type: "user", uuid: message.uuid, message: message.message });
  const uuid = randomUUID();
  const reply = { id: "msg_" + uuid, type: "message", role: "assistant", model: ${JSON.stringify(CLAUDE_MODEL)},
    content: [{ type: "text", text: "Seen." }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
  save({ type: "assistant", uuid, message: reply });
  write(frame({ type: "assistant", uuid, message: reply, user_message_uuid: message.uuid }));
  write(frame({ type: "result", subtype: "success", is_error: false, result: "Seen.", uuid: randomUUID(),
    user_message_uuid: message.uuid, user_message_uuids: [message.uuid], terminal_reason: "completed",
    duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
    permission_denials: [] }));
};
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request")
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
    else if (message.type === "user") turn(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

class ClaudeStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "claude";
  readonly contextCompaction = "native";
  readonly #real: InstanceType<typeof ClaudeAgentClient>;
  readonly readHistory: ReadProviderHistory;

  constructor(cli: ClaudeCliInfo) {
    super();
    this.#real = new ClaudeAgentClient(cli);
    this.readHistory = this.#real.readHistory;
    this.#real.on("notification", (notification) => this.emit("notification", notification));
    this.#real.on("request", (request) => this.emit("request", request));
    this.#real.on("diagnostic", (message) => this.emit("diagnostic", message));
    this.#real.on("exit", (error) => this.emit("exit", error));
  }

  get running(): boolean {
    return this.#real.running;
  }

  start(): void {
    this.#real.start();
  }

  stop() {
    return this.#real.stop();
  }

  canReleaseProcess = () => this.#real.canReleaseProcess();

  holdsBackgroundWork(externalThreadId: string) {
    return this.#real.holdsBackgroundWork(externalThreadId);
  }

  wakesAfterBackgroundWork(externalThreadId: string) {
    return this.#real.wakesAfterBackgroundWork(externalThreadId);
  }

  releaseThread(externalThreadId: string) {
    return this.#real.releaseThread(externalThreadId);
  }

  releaseIdleThreads() {
    return this.#real.releaseIdleThreads();
  }

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
    if (!this.#real.running) return this.#real.request(method, params, decoder, timeoutMs);
    switch (method) {
      case "account/read":
        return providerSync(() => decoder({ account: { type: "claude", email: "claude@example.com" } }));
      case "account/rateLimits/read":
        return providerSync(() => decoder({ rateLimits: null, rateLimitsByLimitId: null }));
      case "model/list":
        return providerSync(() => decoder({ data: [{ model: CLAUDE_MODEL, displayName: "Claude" }] }));
      default:
        return this.#real.request(method, params, decoder, timeoutMs);
    }
  }

  notify(): void {
    this.#real.notify();
  }

  respond(id: RequestId, result: unknown): void {
    this.#real.respond(id, result);
  }

  respondError(id: RequestId, error: Parameters<AgentClient["respondError"]>[1]): void {
    this.#real.respondError(id, error);
  }
}

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

interface ProviderImage {
  mediaType: string;
  data: string;
}

interface ProviderTurn {
  text: string;
  images: ProviderImage[];
}

function providerTurns(): ProviderTurn[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const entry = JSON.parse(line);
      const content = isRecord(entry) && Array.isArray(entry.content) ? entry.content.filter(isRecord) : [];
      return {
        text: content
          .flatMap((block) => (block.type === "text" && isString(block.text) ? [block.text] : []))
          .join("\n"),
        images: content.flatMap((block) => {
          const source = block.type === "image" && isRecord(block.source) ? block.source : null;
          return source && isString(source.media_type) && isString(source.data)
            ? [{ mediaType: source.media_type, data: source.data }]
            : [];
        }),
      };
    });
}

const report: { checks: { name: string; passed: boolean; detail?: string }[]; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};

function check(name: string, condition: boolean, detail?: string): void {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  if (!condition) throw new Error(detail ? `${name}: ${detail}` : name);
}

const png = markerPng(4);
const screenshotPath = join(root, "Screenshot 2026-12-01 at 2.49.55 PM.png");
await writeFile(screenshotPath, png);
await writeFile(claudeExecutable, STAND_IN_CLAUDE, { mode: 0o755 });

function startService(database: InstanceType<typeof MarionDatabase>) {
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "claude",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
    clientFactory: (_provider, cli) => new ClaudeStandIn(cli),
  });
  return { store, mailbox, agents };
}

let database = new MarionDatabase(userData);
let service = startService(database);
const idle = (agentId: string) =>
  !service.agents
    .listQueue(agentId)
    .deliveries.some((delivery) => ["queued", "starting", "running"].includes(delivery.status));

try {
  check("the marker image holds the marker colour", firstPixel(png).join() === MARKER.join());
  await runCauseEffect(service.agents.initialize());
  const agent = await runCauseEffect(
    service.agents.createAgent({
      name: "Vision",
      description: "Looks at screenshots.",
      avatarSeed: "vision",
      avatarHue: null,
      initialMessage: "First message.",
      provider: "claude",
      model: CLAUDE_MODEL,
    }),
  );
  await waitFor("the first turn to end", () => providerTurns().length > 0 && idle(agent.id));
  const threadId = service.store.list().find((item) => item.id === agent.id)?.threadId;
  if (!threadId) throw new Error("The agent has no chat thread.");

  const sendImage = async (text: string, attachmentIds: string[]) => {
    const before = providerTurns().length;
    const receipt = await runCauseEffect(
      service.agents.sendMessage({ agentId: agent.id, text, attachmentDraftIds: attachmentIds }),
    );
    const deliveryId = receipt.deliveries[0]?.id;
    if (!deliveryId) throw new Error("The message has no delivery.");
    const status = await waitFor("the image message to settle", () => {
      const found = service.mailbox.getDelivery(deliveryId)?.delivery.status;
      return found === "completed" || found === "failed" ? found : null;
    });
    await waitFor("the agent to be idle", () => idle(agent.id));
    return { status, turn: providerTurns()[before] };
  };

  const pasted = await runCauseEffect(
    service.mailbox.prepareImportedAttachments([], [{ name: "image.png", mimeType: "image/png", bytes: png }]),
  );
  const pastedId = pasted[0]?.id;
  check("a pasted image becomes a draft attachment", pastedId !== undefined);
  const imageOnly = await sendImage("", pastedId ? [pastedId] : []);
  check("an image with no text is delivered", imageOnly.status === "completed", imageOnly.status);
  const sentPixels = imageOnly.turn?.images[0];
  check(
    "the vision provider receives the pasted image bytes",
    imageOnly.turn?.images.length === 1 &&
      sentPixels?.mediaType === "image/png" &&
      sentPixels.data === png.toString("base64"),
    JSON.stringify(imageOnly.turn?.images.map((image) => ({ type: image.mediaType, length: image.data.length }))),
  );
  check(
    "the provider image shows the marker colour",
    sentPixels !== undefined && firstPixel(Buffer.from(sentPixels.data, "base64")).join() === MARKER.join(),
  );

  const picked = await runCauseEffect(service.mailbox.prepareAttachments([screenshotPath]));
  const pickedId = picked[0]?.id;
  check("a picked screenshot file becomes a draft attachment", pickedId !== undefined);
  const withText = await sendImage("What is the colour in this screenshot?", pickedId ? [pickedId] : []);
  check("a picked screenshot with text is delivered", withText.status === "completed", withText.status);
  check(
    "the vision provider receives the picked screenshot bytes and the text",
    withText.turn?.images[0]?.data === png.toString("base64") &&
      (withText.turn?.text.includes("What is the colour in this screenshot?") ?? false),
  );

  const ownerImages = (messages: ReturnType<typeof database.readConversationPage>["messages"]) =>
    messages.filter((message) => message.author === "user" && (message.attachments?.length ?? 0) > 0);
  const shown = ownerImages(database.readConversationPage(agent.id, threadId, { type: "latest" }, 200).messages);
  check("the chat keeps both owner image messages", shown.length === 2, String(shown.length));
  const shownAttachments = shown.flatMap((message) => message.attachments ?? []);
  check(
    "each owner image has a preview link for its inline thumbnail",
    shownAttachments.every(
      (attachment) => attachment.mimeType === "image/png" && attachment.previewUrl?.startsWith("marion-attachment:"),
    ),
    JSON.stringify(shownAttachments.map((attachment) => attachment.previewUrl)),
  );

  await runCauseEffect(service.agents.stop());
  database.close();
  database = new MarionDatabase(userData);
  service = startService(database);
  await runCauseEffect(service.agents.initialize());
  const reloaded = ownerImages(database.readConversationPage(agent.id, threadId, { type: "latest" }, 200).messages);
  check("after a restart the chat keeps both owner image messages", reloaded.length === 2, String(reloaded.length));
  for (const attachment of reloaded.flatMap((message) => message.attachments ?? [])) {
    const resolved = await runCauseEffect(service.mailbox.resolveAttachment(attachment.id));
    const bytes = resolved ? await readFile(resolved.path) : null;
    check(
      `after a restart ${attachment.name} opens with its original bytes`,
      bytes?.equals(png) === true,
      resolved?.path ?? "unresolved",
    );
  }

  const owner = service.store.list().find((item) => item.id === agent.id);
  const solo: AgentSummary | undefined = owner ? { ...owner, id: "agent-solo", privateChat: true } : undefined;
  const roster = owner && solo ? [owner, solo] : [];
  const handoff = privateChatRefusal(
    "send_message",
    {
      recipientAgentIds: ["agent-solo"],
      text: "See this screenshot.",
      attachmentIds: shownAttachments.map((a) => a.id),
    },
    agent.id,
    roster,
  );
  check("a handoff of the owner's image to a private chat agent is refused", handoff !== null, String(handoff));
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  await runCauseEffect(service.agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  if (report.passed) await rm(root, { recursive: true, force: true });
  else process.stderr.write(`kept ${root}\n`);
  process.stdout.write(
    `owner-image-vision-e2e: ${report.checks.filter((item) => item.passed).length}/${report.checks.length} checks passed\n`,
  );
  if (!report.passed) {
    process.stderr.write(`${report.error ?? "failed"}\n`);
    process.exitCode = 1;
  }
}
