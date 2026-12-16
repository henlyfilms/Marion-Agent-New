import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { defaultProviderModel } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect, Result } from "effect";

const out = resolve(import.meta.dirname, "../.marion-build/image-pipeline-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-image-pipeline-"));
const fixtures = join(root, "fixtures");
const sipsRoot = join(root, "sips-temporary");
const home = join(root, "home");
const claudeConfig = join(home, ".claude");
await mkdir(fixtures, { recursive: true });
await mkdir(sipsRoot, { recursive: true });
await mkdir(join(claudeConfig, "projects", "stand-in"), { recursive: true });
process.env.HOME = home;
process.env.CLAUDE_CONFIG_DIR = claudeConfig;

const { imageFitter, prepareImageFile, sipsImageCodec } = await import("../src/backend/agent/image-fit");
const { IMAGE_LIMITS, IMAGE_TARGETS } = await import("../src/backend/agent/image-limits");
const { ImageFitError } = await import("../src/backend/agent/image-reader");
const { ClaudeAgentClient } = await import("../src/backend/claude-client");
const { CodexAppServerClient } = await import("../src/backend/app-server-client");
const { OllamaAgentClient } = await import("../src/backend/ollama-client");
const { PiAgentClient } = await import("../src/backend/pi-client");
const { requireProviderDriver } = await import("../src/backend/provider-drivers");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { getString, isRecord } = await import("../src/backend/protocol");
type AgentClient = import("../src/backend/agent-client").AgentClient;
type AppServerNotification = import("../src/backend/protocol").AppServerNotification;
type ImageTarget = import("../src/backend/agent/image-limits").ImageTarget;

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const GREEN: Rgb = [0, 200, 0];
type Rgb = [number, number, number];

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}
const report: { passed: boolean; platform: string; checks: Check[]; errors: string[] } = {
  passed: false,
  platform: process.platform,
  checks: [],
  errors: [],
};

async function check(name: string, run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
    report.checks.push({ name, passed: true });
  } catch (error) {
    report.checks.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) });
  }
}

function sips(...args: string[]): string {
  return execFileSync("/usr/bin/sips", args, { encoding: "utf8" });
}

function bmp(width: number, height: number, pixel: (x: number, y: number) => Rgb): Buffer {
  const row = Math.ceil((width * 3) / 4) * 4;
  const file = Buffer.alloc(54 + row * height);
  file.write("BM", 0, "latin1");
  file.writeUInt32LE(file.length, 2);
  file.writeUInt32LE(54, 10);
  file.writeUInt32LE(40, 14);
  file.writeInt32LE(width, 18);
  file.writeInt32LE(height, 22);
  file.writeUInt16LE(1, 26);
  file.writeUInt16LE(24, 28);
  file.writeUInt32LE(row * height, 34);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [red, green, blue] = pixel(x, y);
      const at = 54 + (height - 1 - y) * row + x * 3;
      file[at] = blue;
      file[at + 1] = green;
      file[at + 2] = red;
    }
  return file;
}

function readBmp(file: Buffer): { width: number; height: number; pixel: (x: number, y: number) => Rgb } {
  const offset = file.readUInt32LE(10);
  const width = file.readInt32LE(18);
  const signedHeight = file.readInt32LE(22);
  const height = Math.abs(signedHeight);
  const bytes = file.readUInt16LE(28) / 8;
  const row = Math.ceil((width * bytes) / 4) * 4;
  return {
    width,
    height,
    pixel: (x, y) => {
      const line = signedHeight < 0 ? y : height - 1 - y;
      const at = offset + line * row + x * bytes;
      return [file[at + 2] ?? 0, file[at + 1] ?? 0, file[at] ?? 0];
    },
  };
}

function webp(width: number, height: number, [red, green, blue]: Rgb): Buffer {
  const bits: number[] = [];
  const put = (value: number, count: number) => {
    for (let index = 0; index < count; index++) bits.push((value >> index) & 1);
  };
  put(width - 1, 14);
  put(height - 1, 14);
  put(0, 1);
  put(0, 3);
  put(0, 1);
  put(0, 1);
  put(0, 1);
  for (const symbol of [green, red, blue, 255, 0]) {
    put(1, 1);
    put(0, 1);
    put(1, 1);
    put(symbol, 8);
  }
  const data = Buffer.alloc(1 + Math.ceil(bits.length / 8));
  data[0] = 0x2f;
  for (const [index, bit] of bits.entries())
    data[1 + (index >> 3)] = (data[1 + (index >> 3)] ?? 0) | (bit << (index & 7));
  const chunk = Buffer.concat([Buffer.from("VP8L"), Buffer.alloc(4), data, Buffer.alloc(data.length % 2)]);
  chunk.writeUInt32LE(data.length, 4);
  const riff = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), chunk]);
  riff.writeUInt32LE(riff.length - 8, 4);
  return riff;
}

function withExif(jpeg: Buffer, orientation: number): Buffer {
  const u16 = (value: number) => Buffer.from([value >> 8, value & 255]);
  const u32 = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  const entry = (tag: number, type: number, count: number, value: Buffer) =>
    Buffer.concat([u16(tag), u16(type), u32(count), value, Buffer.alloc(4 - value.length)]);
  const gpsOffset = 8 + 2 + 2 * 12 + 4;
  const ifd = Buffer.concat([
    u16(2),
    entry(0x0112, 3, 1, u16(orientation)),
    entry(0x8825, 4, 1, u32(gpsOffset)),
    u32(0),
  ]);
  const gps = Buffer.concat([u16(1), entry(0x0001, 2, 2, Buffer.from("N\0")), u32(0)]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0"), Buffer.from("MM"), u16(42), u32(8), ifd, gps]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), u16(payload.length + 2), payload]);
  return Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]);
}

function animatedGif(gif: Buffer): Buffer {
  const flags = gif[10] ?? 0;
  const start = 13 + (flags & 0x80 ? 3 * 2 ** ((flags & 0x07) + 1) : 0);
  const end = gif.lastIndexOf(0x3b);
  const frames = gif.subarray(start, end);
  return Buffer.concat([gif.subarray(0, start), frames, frames, Buffer.from([0x3b])]);
}

function hasMetadata(bytes: Buffer): boolean {
  return bytes.includes(Buffer.from("Exif\0\0", "latin1")) || bytes.includes(Buffer.from("eXIf", "latin1"));
}

async function decoded(bytes: Buffer, name: string) {
  const folder = join(root, "decoded");
  await mkdir(folder, { recursive: true });
  const source = join(folder, `${name}.img`);
  const target = join(folder, `${name}.bmp`);
  await writeFile(source, bytes);
  sips("-s", "format", "bmp", source, "--out", target);
  return readBmp(await readFile(target));
}

function near(actual: Rgb, expected: Rgb): boolean {
  return actual.every((value, index) => Math.abs(value - (expected[index] ?? 0)) <= 60);
}

async function assertUpright(bytes: Buffer, name: string): Promise<void> {
  const image = await decoded(bytes, name);
  assert.ok(image.height > image.width, `${name} must be portrait, got ${image.width}x${image.height}.`);
  const at = (fx: number, fy: number) => image.pixel(Math.floor(image.width * fx), Math.floor(image.height * fy));
  assert.ok(near(at(0.75, 0.25), RED), `${name} top right must be red, got ${at(0.75, 0.25)}.`);
  assert.ok(near(at(0.25, 0.25), BLUE), `${name} top left must be blue, got ${at(0.25, 0.25)}.`);
  assert.ok(near(at(0.75, 0.75), BLUE), `${name} bottom right must be blue, got ${at(0.75, 0.75)}.`);
}

const pattern = (x: number, y: number): Rgb => (x < 150 && y < 100 ? RED : BLUE);

async function makeFixtures() {
  const base = join(fixtures, "base.bmp");
  await writeFile(base, bmp(300, 200, pattern));
  for (const [format, name] of [
    ["jpeg", "base.jpg"],
    ["png", "base.png"],
    ["gif", "base.gif"],
    ["heic", "base.heic"],
    ["avif", "base.avif"],
  ] as const)
    sips("-s", "format", format, base, "--out", join(fixtures, name));
  await writeFile(join(fixtures, "turned.jpg"), withExif(await readFile(join(fixtures, "base.jpg")), 6));
  sips("-s", "format", "heic", join(fixtures, "turned.jpg"), "--out", join(fixtures, "turned.heic"));
  await writeFile(join(fixtures, "moving.gif"), animatedGif(await readFile(join(fixtures, "base.gif"))));
  await writeFile(join(fixtures, "plain.webp"), webp(64, 32, GREEN));
  let seed = 7;
  const noise = (): number => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed >>> 24;
  };
  await writeFile(
    join(fixtures, "noise.bmp"),
    bmp(4000, 3000, () => [noise(), noise(), noise()]),
  );
  sips(
    "-s",
    "format",
    "jpeg",
    "-s",
    "formatOptions",
    "100",
    join(fixtures, "noise.bmp"),
    "--out",
    join(fixtures, "huge.jpg"),
  );
  const heic = await readFile(join(fixtures, "base.heic"));
  await writeFile(join(fixtures, "broken.heic"), Buffer.concat([heic.subarray(0, 64), Buffer.alloc(512, 7)]));
  await writeFile(join(fixtures, "notes.png"), "These are notes, not a picture.\n");
}

const fitter = imageFitter(sipsImageCodec({ temporaryRoot: sipsRoot }));
const fitResult = (path: string, target: ImageTarget) =>
  readFile(path).then((bytes) => Effect.runPromise(Effect.result(fitter(bytes, target))));

async function fitMatrix() {
  const readable = [
    "base.jpg",
    "base.png",
    "base.gif",
    "base.heic",
    "base.avif",
    "turned.jpg",
    "turned.heic",
    "moving.gif",
    "plain.webp",
    "huge.jpg",
  ];
  for (const target of IMAGE_TARGETS) {
    const limit = IMAGE_LIMITS[target];
    for (const name of readable) {
      await check(`fit ${name} for ${target}`, async () => {
        const result = await fitResult(join(fixtures, name), target);
        assert.ok(Result.isSuccess(result), Result.isFailure(result) ? result.failure.detail : "");
        const image = result.success;
        const bytes = Buffer.from(image.base64, "base64");
        assert.ok(
          limit.accepts.some((mime) => mime === image.mimeType),
          `${image.mimeType} is not accepted.`,
        );
        assert.ok(Math.max(image.width, image.height) <= limit.maxEdge, `${image.width}x${image.height} is too large.`);
        assert.ok(bytes.length <= limit.maxBytes, `${bytes.length} bytes is too large.`);
        assert.equal(image.dataUrl, `data:${image.mimeType};base64,${image.base64}`);
        if (image.changed) assert.equal(hasMetadata(bytes), false, "A re-encoded image must have no EXIF or GPS.");
        if (name.startsWith("turned")) {
          assert.equal(image.changed, true);
          assert.deepEqual([image.sourceWidth, image.sourceHeight], [200, 300]);
          await assertUpright(bytes, `${target}-${name}`);
        }
        if (name === "moving.gif") assert.notEqual(image.mimeType, "image/gif");
        if (name.endsWith(".heic") || name.endsWith(".avif")) assert.equal(image.changed, true);
        if (name === "huge.jpg") assert.equal(image.changed, true);
        if (name === "base.jpg" && target === "claude") assert.equal(image.changed, false);
      });
    }
  }
  await check("a broken HEIC gives a clear convert error", async () => {
    const result = await fitResult(join(fixtures, "broken.heic"), "claude");
    assert.ok(Result.isFailure(result));
    assert.ok(result.failure instanceof ImageFitError);
    assert.ok(["convertFailed", "unsupported"].includes(result.failure.reason), result.failure.reason);
  });
  await check("a text file named .png is refused by content, not by name", async () => {
    const result = await fitResult(join(fixtures, "notes.png"), "claude");
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure.reason, "unsupported");
  });
  await check("sips stops at its deadline", async () => {
    const slow = imageFitter(sipsImageCodec({ temporaryRoot: sipsRoot, deadlineMs: 1 }));
    const result = await Effect.runPromise(Effect.result(slow(await readFile(join(fixtures, "huge.jpg")), "claude")));
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure.reason, "convertFailed");
    assert.match(result.failure.detail, /did not finish/u);
  });
  await check("without a converter, a HEIC gives a convert error", async () => {
    const result = await Effect.runPromise(
      Effect.result(imageFitter(null)(await readFile(join(fixtures, "base.heic")), "claude")),
    );
    assert.ok(Result.isFailure(result));
    assert.equal(result.failure.reason, "convertFailed");
  });
  await check("a missing file gives a clear message", async () => {
    const prepared = await Effect.runPromise(prepareImageFile(join(fixtures, "gone.jpg"), "claude", fitter));
    assert.deepEqual(prepared, {
      kind: "problem",
      message: sourceText("error.attachment.imageNotFound", { name: "gone.jpg" }),
    });
  });
  await check("every sips temporary folder is removed", async () => {
    assert.deepEqual(await readdir(sipsRoot), []);
  });
}

const childSource = String.raw`
const fs = require("node:fs");
const readline = require("node:readline");
const [mode, logPath, sessionFile] = process.argv.slice(2);
const log = (entry) => fs.appendFileSync(logPath, JSON.stringify({ pid: process.pid, ...entry }) + "\n");
const send = (frame) => process.stdout.write(JSON.stringify(frame) + "\n");
let sessions = 0;
const lines = readline.createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", (line) => {
  const message = JSON.parse(line);
  const method = mode === "pi" ? message.type : message.method;
  const params = mode === "pi" ? message : message.params ?? {};
  if (message.id === undefined) return;
  const reply = (result) => mode === "pi"
    ? send({ type: "response", id: message.id, command: method, success: true, data: result })
    : send({ jsonrpc: "2.0", id: message.id, result });
  if (mode === "acp" && method === "session/prompt") {
    log({ event: "prompt", images: params.prompt.filter((b) => b.type === "image").map((b) => ({ mime: b.mimeType, data: b.data })),
      text: params.prompt.filter((b) => b.type === "text").map((b) => b.text).join("\n") });
    send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: params.sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "OK" } } } });
    return reply({ stopReason: "end_turn" });
  }
  if (mode === "pi" && method === "prompt") {
    log({ event: "prompt", images: (params.images ?? []).map((b) => ({ mime: b.mimeType, data: b.data })), text: params.message });
    return reply({ disposition: "handled" });
  }
  if (mode === "codex" && method === "turn/start") {
    const images = params.input.filter((b) => b.type === "image").map((b) => {
      const match = /^data:([^;]+);base64,(.*)$/s.exec(b.url);
      return { mime: match[1], data: match[2] };
    });
    log({ event: "prompt", images, local: params.input.filter((b) => b.type === "localImage").length,
      text: params.input.filter((b) => b.type === "text").map((b) => b.text).join("\n") });
    reply({ turn: { id: "codex-turn", status: "inProgress" } });
    return send({ jsonrpc: "2.0", method: "turn/completed",
      params: { threadId: params.threadId, turn: { id: "codex-turn", status: "completed", items: [] } } });
  }
  if (mode === "acp" && method === "initialize") return reply({ protocolVersion: 1,
    agentInfo: { name: "image-fixture", version: "1" }, agentCapabilities: { promptCapabilities: { image: true } } });
  if (mode === "acp" && method === "session/new") return reply({ sessionId: "fixture-" + (++sessions) });
  if (mode === "pi" && method === "get_state") return reply({ sessionFile });
  if (mode === "pi" && method === "get_session_stats") return reply({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
  if (mode === "pi" && ["switch_session", "set_model"].includes(method)) return reply({});
  if (mode === "codex") return reply({});
  send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Fixture does not implement " + method } });
});
`;

const claudeLog = join(root, "claude.jsonl");
const claudeSource = `#!${process.execPath}
const fs = require("node:fs");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) { process.stdout.write("2.1.329 (Claude Code)\\n"); process.exit(0); }
const option = (name) => { const i = args.findIndex((a) => a === name || a.startsWith(name + "=")); if (i < 0) return null;
  return args[i] === name ? (args[i + 1] ?? null) : args[i].slice(name.length + 1); };
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const transcript = join(${JSON.stringify(join(claudeConfig, "projects", "stand-in"))}, sessionId + ".jsonl");
const write = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
const frame = (m) => ({ ...m, parent_tool_use_id: null, session_id: sessionId });
const turn = (message) => {
  const content = Array.isArray(message.message.content) ? message.message.content : [{ type: "text", text: message.message.content }];
  fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify({ event: "prompt",
    images: content.filter((b) => b.type === "image").map((b) => ({ mime: b.source.media_type, data: b.source.data })),
    text: content.filter((b) => b.type === "text").map((b) => b.text).join("\\n") }) + "\\n");
  fs.appendFileSync(transcript, JSON.stringify({ type: "user", uuid: message.uuid, message: message.message, sessionId,
    parentUuid: null, timestamp: new Date().toISOString(), isSidechain: false }) + "\\n");
  const uuid = randomUUID();
  const reply = { id: "msg_" + uuid, type: "message", role: "assistant", model: ${JSON.stringify(defaultProviderModel("claude"))},
    content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
  write(frame({ type: "assistant", uuid, message: reply, user_message_uuid: message.uuid }));
  write(frame({ type: "result", subtype: "success", is_error: false, result: "OK", uuid: randomUUID(),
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

interface Prompt {
  images: Array<{ mime: string; data: string }>;
  text: string;
  local?: number;
}

async function prompts(path: string): Promise<Prompt[]> {
  const content = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return content
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.event === "prompt");
}

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}

function noisePng(edge: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(edge, 0);
  header.writeUInt32BE(edge, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: edge }, () => Buffer.concat([Buffer.alloc(1), randomBytes(edge * 3)]));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(Buffer.concat(rows))),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function runTurn(
  client: AgentClient,
  threadId: string,
  model: string | null,
  images = [join(fixtures, "turned.heic"), join(fixtures, "gone.jpg")],
) {
  const warnings: string[] = [];
  let finish: (status: string | null) => void = () => {};
  const done = new Promise<string | null>((resolveTurn) => {
    finish = resolveTurn;
  });
  const timer = setTimeout(() => finish("deadline"), 30_000);
  const listener = (event: AppServerNotification) => {
    if (getString(event.params, "threadId") !== threadId) return;
    if (event.method === "warning") warnings.push(getString(event.params, "message") ?? "");
    if (event.method === "error") finish(`error: ${JSON.stringify(event.params)}`);
    if (event.method === "turn/completed")
      finish(isRecord(event.params) ? getString(event.params.turn, "status") : null);
  };
  client.on("notification", listener);
  try {
    await runCauseEffect(
      client.request(
        "turn/start",
        {
          threadId,
          ...(model ? { model } : {}),
          input: [
            { type: "text", text: "Look at these photos." },
            ...images.map((path) => ({ type: "localImage", path })),
          ],
        },
        (value) => value,
      ),
    );
    return { status: await done, warnings };
  } finally {
    clearTimeout(timer);
    client.off("notification", listener);
  }
}

async function shellFixture(name: string, mode: string, log: string): Promise<string> {
  const executable = join(root, `${name}-fixture`);
  const args = [process.execPath, join(root, "fixture.cjs"), mode, log, join(root, `${name}-session.jsonl`)];
  const quoted = args.map((value) => `'${value.replaceAll("'", "'\\''")}'`).join(" ");
  await writeFile(executable, `#!/bin/sh\nexec ${quoted}\n`);
  await chmod(executable, 0o700);
  return executable;
}

const missing = sourceText("error.attachment.imageNotFound", { name: "gone.jpg" });

async function verifyClient(
  name: string,
  target: ImageTarget,
  log: string,
  outcome: { status: string | null; warnings: string[] },
) {
  await check(`${name} sends an upright, fitted HEIC and reports the missing image inline`, async () => {
    assert.equal(outcome.status, "completed", `The turn ended as ${outcome.status}.`);
    assert.ok(outcome.warnings.includes(missing), `Warnings: ${JSON.stringify(outcome.warnings)}`);
    const prompt = (await prompts(log)).at(-1);
    assert.ok(prompt, "The provider received no prompt.");
    assert.ok(prompt.text.includes(missing), "The bot must see the missing image message.");
    assert.equal(prompt.images.length, 1, "Exactly one image must reach the provider.");
    const [image] = prompt.images;
    assert.ok(image);
    const limit = IMAGE_LIMITS[target];
    assert.ok(
      limit.accepts.some((mime) => mime === image.mime),
      `${image.mime} is not accepted by ${target}.`,
    );
    const bytes = Buffer.from(image.data, "base64");
    assert.ok(bytes.length <= limit.maxBytes);
    assert.equal(hasMetadata(bytes), false);
    await assertUpright(bytes, `client-${name}`);
  });
}

async function clientChecks() {
  await writeFile(join(root, "fixture.cjs"), childSource);
  const clients: AgentClient[] = [];
  try {
    const acpLog = join(root, "acp.jsonl");
    const acpExecutable = await shellFixture("acp", "acp", acpLog);
    const acp = requireProviderDriver("acp").createClient({ executable: acpExecutable, version: "fixture" }, 15_000, {
      apiKey: () => null,
      customProviders: () => [],
      mcpServers: () => [],
      fitImage: fitter,
      customAgents: () => [
        { id: "image-fixture", name: "Image fixture", command: acpExecutable, args: [], env: [], usagePrompt: null },
      ],
    });
    clients.push(acp);
    acp.start();
    const acpThread = await runCauseEffect(
      acp.request("thread/start", { cwd: root, model: "image-fixture/default" }, (value) =>
        isRecord(value) ? getString(value.thread, "id") : null,
      ),
    );
    assert.ok(acpThread);
    await verifyClient("ACP", "acp", acpLog, await runTurn(acp, acpThread, "image-fixture/default"));
    await check("ACP tells the chat about each image that does not fit in one request", async () => {
      const noise = join(fixtures, "noise.png");
      await writeFile(noise, noisePng(1050));
      const outcome = await runTurn(acp, acpThread, "image-fixture/default", Array(8).fill(noise));
      assert.equal(outcome.status, "completed");
      const sent = (await prompts(acpLog)).at(-1);
      const asFile = sourceText("error.attachment.imageAsFile", { name: "noise.png" });
      const left = outcome.warnings.filter((warning) => warning === asFile).length;
      assert.ok(left > 0, "The chat shows which images were left out.");
      assert.equal((sent?.images.length ?? 0) + left, 8, "No image disappears without a message.");
    });

    const piLog = join(root, "pi.jsonl");
    const pi = new PiAgentClient(
      { executable: await shellFixture("pi", "pi", piLog), version: "fixture" },
      { requestTimeoutMs: 15_000, providerStateDirectory: root, fitImage: fitter },
    );
    clients.push(pi);
    pi.start();
    const piThread = await runCauseEffect(
      pi.request("thread/start", { cwd: root }, (value) => (isRecord(value) ? getString(value.thread, "id") : null)),
    );
    assert.ok(piThread);
    await verifyClient("Pi", "pi", piLog, await runTurn(pi, piThread, null));

    const codexLog = join(root, "codex.jsonl");
    const codex = new CodexAppServerClient(
      await shellFixture("codex", "codex", codexLog),
      15_000,
      undefined,
      undefined,
      [],
      undefined,
      fitter,
    );
    clients.push(codex);
    codex.start();
    await verifyClient("Codex", "codex", codexLog, await runTurn(codex, "codex-thread", null));
    await check("Codex keeps a ready image as a local path", async () => {
      const ready = join(fixtures, "base.jpg");
      await runCauseEffect(
        codex.request(
          "turn/start",
          { threadId: "codex-thread", input: [{ type: "localImage", path: ready }] },
          (value) => value,
        ),
      );
      const prompt = (await prompts(codexLog)).at(-1);
      assert.equal(prompt?.local, 1);
      assert.equal(prompt?.images.length, 0);
    });

    const claudeExecutable = join(root, "claude");
    await writeFile(claudeExecutable, claudeSource);
    await chmod(claudeExecutable, 0o700);
    const claude = new ClaudeAgentClient(
      { executable: claudeExecutable, version: "2.1.329" },
      undefined,
      undefined,
      15_000,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      fitter,
    );
    clients.push(claude);
    claude.on("request", (request) => claude.respond(request.id, { decision: "accept" }));
    claude.start();
    const model = defaultProviderModel("claude");
    const claudeThread = await runCauseEffect(
      claude.request("thread/start", { cwd: root, model, developerInstructions: "Answer briefly." }, (value) =>
        isRecord(value) ? getString(value.thread, "id") : null,
      ),
    );
    assert.ok(claudeThread);
    await verifyClient("Claude", "claude", claudeLog, await runTurn(claude, claudeThread, model));

    const ollamaLog = join(root, "ollama.jsonl");
    const server = createServer(async (request: IncomingMessage, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      if (request.url !== "/api/chat") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ models: [] }));
        return;
      }
      const sent = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const last = sent.messages.at(-1);
      await writeFile(
        ollamaLog,
        `${JSON.stringify({
          event: "prompt",
          images: (last.images ?? []).map((data: string) => ({ mime: "image/jpeg", data })),
          text: last.content,
        })}\n`,
        { flag: "a" },
      );
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        `${JSON.stringify({ model: sent.model, message: { role: "assistant", content: "OK" }, done: true, prompt_eval_count: 1, eval_count: 1 })}\n`,
      );
    });
    await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
    try {
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      const ollama = new OllamaAgentClient({
        endpoints: () => [
          {
            id: "ollama",
            name: "Ollama",
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: null,
            models: [{ id: "vision", name: "vision" }],
            headers: [],
          },
        ],
        requestTimeoutMs: 15_000,
        fitImage: fitter,
      });
      clients.push(ollama);
      ollama.start();
      const ollamaThread = await runCauseEffect(
        ollama.request("thread/start", { cwd: root, model: "ollama/vision" }, (value) =>
          isRecord(value) ? getString(value.thread, "id") : null,
        ),
      );
      assert.ok(ollamaThread);
      const outcome = await runTurn(ollama, ollamaThread, "ollama/vision");
      await check("Ollama receives a JPEG or PNG", async () => {
        const [image] = (await prompts(ollamaLog)).at(-1)?.images ?? [];
        assert.ok(image);
        const head = Buffer.from(image.data, "base64");
        assert.ok(head[0] === 0xff || head[0] === 0x89, "Ollama must receive a JPEG or a PNG.");
      });
      await verifyClient("Ollama", "ollama", ollamaLog, outcome);
    } finally {
      await new Promise<void>((closed) => server.close(() => closed()));
    }
  } finally {
    for (const client of clients) await runCauseEffect(client.stop());
  }
}

try {
  if (process.platform !== "darwin") throw new Error("This check needs macOS sips to make its fixtures.");
  await makeFixtures();
  await fitMatrix();
  await clientChecks();
} catch (error) {
  report.errors.push(error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  report.passed = report.errors.length === 0 && report.checks.length > 0 && report.checks.every((item) => item.passed);
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  const failed = report.checks.filter((item) => !item.passed);
  process.stdout.write(
    `${JSON.stringify({ passed: report.passed, checks: report.checks.length, failed, errors: report.errors, report: join(out, "report.json") }, null, 2)}\n`,
  );
  process.exitCode = report.passed ? 0 : 1;
}
