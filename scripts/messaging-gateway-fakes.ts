import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  connect as connectTcp,
  createServer as createTcpServer,
  type Socket,
  type Server as TcpServer,
} from "node:net";
import { DatabaseSync } from "node:sqlite";
import type { CanUseTool, HookCallback, Options, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { type WebSocket, WebSocketServer } from "ws";

export interface SeenRequest {
  path: string;
  authorization: string;
  body: DynamicRecord;
}

function listen(server: Server | TcpServer): Promise<number> {
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      done(typeof address === "object" && address !== null ? address.port : 0);
    }),
  );
}

function close(server: Server | TcpServer): Promise<void> {
  return new Promise((done) => server.close(() => done()));
}

async function readBody(request: IncomingMessage): Promise<DynamicRecord> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  const parsed = JSON.parse(text);
  return isDynamicRecord(parsed) ? parsed : {};
}

function json(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

export class FakeTelegram {
  readonly token: string;
  readonly requests: SeenRequest[] = [];
  readonly sent: DynamicRecord[] = [];
  readonly offsets: number[] = [];
  rateLimitNext = 0;
  #updates: DynamicRecord[] = [];
  #nextUpdate = 1;
  #waiters: (() => void)[] = [];
  #server: Server;
  base = "";

  constructor(token: string) {
    this.token = token;
    this.#server = createServer((request, response) => void this.#handle(request, response));
  }

  async start(): Promise<void> {
    this.base = `http://127.0.0.1:${await listen(this.#server)}`;
  }

  async stop(): Promise<void> {
    for (const wake of this.#waiters.splice(0)) wake();
    this.#server.closeAllConnections();
    await close(this.#server);
  }

  push(message: { fromId: number; fromName: string; chatId: number; text: string; isBot?: boolean; group?: string }) {
    const updateId = this.#nextUpdate;
    this.#nextUpdate += 1;
    this.#updates.push({
      update_id: updateId,
      message: {
        message_id: 1000 + updateId,
        from: { id: message.fromId, is_bot: message.isBot === true, first_name: message.fromName },
        chat: message.group
          ? { id: message.chatId, type: "group", title: message.group }
          : { id: message.chatId, type: "private", first_name: message.fromName },
        date: Math.floor(Date.now() / 1000),
        text: message.text,
      },
    });
    for (const wake of this.#waiters.splice(0)) wake();
    return updateId;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url ?? "";
    const body = await readBody(request);
    const match = /^\/bot([^/]+)\/(\w+)$/u.exec(url);
    this.requests.push({ path: match?.[2] ?? url, authorization: "", body });
    if (!match || match[1] !== this.token)
      return json(response, 401, { ok: false, error_code: 401, description: "Unauthorized" });
    const method = match[2];
    if (method === "getMe")
      return json(response, 200, { ok: true, result: { id: 999, is_bot: true, username: "marion_test_bot" } });
    if (method === "getUpdates") {
      const offset = typeof body.offset === "number" ? body.offset : 0;
      this.offsets.push(offset);
      const ready = () => this.#updates.filter((update) => Number(update.update_id) >= offset);
      if (ready().length === 0) {
        await new Promise<void>((done) => {
          const timer = setTimeout(done, 300);
          this.#waiters.push(() => {
            clearTimeout(timer);
            done();
          });
        });
      }
      return json(response, 200, { ok: true, result: ready() });
    }
    if (method === "sendMessage") {
      if (this.rateLimitNext > 0) {
        this.rateLimitNext -= 1;
        return json(response, 429, {
          ok: false,
          error_code: 429,
          description: "Too Many Requests",
          parameters: { retry_after: 1 },
        });
      }
      this.sent.push(body);
      return json(response, 200, { ok: true, result: { message_id: 5000 + this.sent.length } });
    }
    return json(response, 404, { ok: false, error_code: 404 });
  }
}

export class FakeSlack {
  readonly appToken: string;
  readonly botToken: string;
  readonly requests: SeenRequest[] = [];
  readonly sent: DynamicRecord[] = [];
  readonly acks: string[] = [];
  connections = 0;
  readonly #lines = new Set<{ open: boolean }>();
  readonly #line = createTcpServer((client) => this.#carry(client));
  #linePort = 0;
  #server: Server;
  #sockets: WebSocketServer;
  #socket: WebSocket | null = null;
  #envelope = 0;
  base = "";
  #port = 0;

  constructor(appToken: string, botToken: string) {
    this.appToken = appToken;
    this.botToken = botToken;
    this.#server = createServer((request, response) => void this.#handle(request, response));
    this.#sockets = new WebSocketServer({ noServer: true });
    this.#server.on("upgrade", (request, socket, head) => {
      this.#sockets.handleUpgrade(request, socket, head, (ws) => this.#connected(ws));
    });
  }

  async start(): Promise<void> {
    this.#port = await listen(this.#server);
    this.#linePort = await listen(this.#line);
    this.base = `http://127.0.0.1:${this.#port}/api`;
  }

  async stop(): Promise<void> {
    for (const client of this.#sockets.clients) client.terminate();
    this.#line.close();
    this.#server.closeAllConnections();
    await close(this.#server);
  }

  online(): boolean {
    return this.#socket !== null;
  }

  drop(): void {
    this.#socket?.terminate();
    this.#socket = null;
  }

  freeze(): void {
    for (const line of this.#lines) line.open = false;
    this.#socket = null;
  }

  #carry(client: Socket): void {
    const line = { open: true };
    this.#lines.add(line);
    const server = connectTcp({ host: "127.0.0.1", port: this.#port });
    for (const [from, to] of [
      [client, server],
      [server, client],
    ] as const) {
      from.on("data", (chunk) => {
        if (line.open) to.write(chunk);
      });
      from.on("error", () => from.destroy());
      from.on("close", () => {
        this.#lines.delete(line);
        to.destroy();
      });
    }
  }

  push(event: { user: string; channel: string; text: string; im?: boolean; botId?: string; ts?: string }): string {
    this.#envelope += 1;
    const envelopeId = `env-${this.#envelope}`;
    const ts = event.ts ?? `1700000000.${String(this.#envelope).padStart(6, "0")}`;
    this.#socket?.send(
      JSON.stringify({
        type: "events_api",
        envelope_id: envelopeId,
        payload: {
          event: {
            type: "message",
            user: event.user,
            channel: event.channel,
            channel_type: event.im === false ? "channel" : "im",
            text: event.text,
            ts,
            ...(event.botId ? { bot_id: event.botId } : {}),
          },
        },
      }),
    );
    return envelopeId;
  }

  #connected(ws: WebSocket): void {
    this.connections += 1;
    this.#socket = ws;
    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString());
      if (
        typeof frame === "object" &&
        frame !== null &&
        "envelope_id" in frame &&
        typeof frame.envelope_id === "string"
      )
        this.acks.push(frame.envelope_id);
    });
    ws.on("close", () => {
      if (this.#socket === ws) this.#socket = null;
    });
    ws.send(JSON.stringify({ type: "hello", num_connections: 1 }));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url ?? "";
    const authorization = request.headers.authorization ?? "";
    const body = await readBody(request);
    const method = url.replace(/^\/api\//u, "");
    this.requests.push({ path: method, authorization, body });
    const bot = authorization === `Bearer ${this.botToken}`;
    const app = authorization === `Bearer ${this.appToken}`;
    if (method === "auth.test")
      return json(
        response,
        200,
        bot ? { ok: true, user_id: "UBOT", team: "Fake team" } : { ok: false, error: "invalid_auth" },
      );
    if (method === "apps.connections.open")
      return json(
        response,
        200,
        app ? { ok: true, url: `ws://127.0.0.1:${this.#linePort}/socket` } : { ok: false, error: "invalid_auth" },
      );
    if (method === "users.info")
      return json(response, 200, { ok: true, user: { name: "ada", profile: { display_name: "Ada" } } });
    if (method === "chat.postMessage") {
      if (!bot) return json(response, 200, { ok: false, error: "invalid_auth" });
      this.sent.push(body);
      return json(response, 200, { ok: true, ts: `1800000000.${this.sent.length}` });
    }
    return json(response, 404, { ok: false, error: "unknown_method" });
  }
}

export class FakeDiscord {
  readonly token: string;
  readonly sent: { channel: string; body: DynamicRecord }[] = [];
  readonly identifies: number[] = [];
  readonly resumes: { session: unknown; seq: unknown }[] = [];
  closes = 0;
  #server: Server;
  #sockets: WebSocketServer;
  #socket: WebSocket | null = null;
  #sequence = 0;
  #history: { s: number; frame: DynamicRecord }[] = [];
  #message = 0;
  base = "";
  #port = 0;

  constructor(token: string) {
    this.token = token;
    this.#server = createServer((request, response) => void this.#handle(request, response));
    this.#sockets = new WebSocketServer({ noServer: true });
    this.#server.on("upgrade", (request, socket, head) => {
      this.#sockets.handleUpgrade(request, socket, head, (ws) => this.#connected(ws));
    });
  }

  async start(): Promise<void> {
    this.#port = await listen(this.#server);
    this.base = `http://127.0.0.1:${this.#port}/api/v10`;
  }

  async stop(): Promise<void> {
    for (const client of this.#sockets.clients) client.terminate();
    this.#server.closeAllConnections();
    await close(this.#server);
  }

  online(): boolean {
    return this.#socket !== null;
  }

  drop(): void {
    this.#socket?.terminate();
    this.#socket = null;
  }

  push(message: { authorId: string; authorName: string; channelId: string; content: string; bot?: boolean }): string {
    this.#message += 1;
    const id = `9000${this.#message}`;
    this.#sequence += 1;
    const frame = {
      op: 0,
      t: "MESSAGE_CREATE",
      s: this.#sequence,
      d: {
        id,
        channel_id: message.channelId,
        content: message.content,
        author: { id: message.authorId, username: message.authorName, bot: message.bot === true },
      },
    };
    this.#history.push({ s: this.#sequence, frame });
    this.#socket?.send(JSON.stringify(frame));
    return id;
  }

  #connected(ws: WebSocket): void {
    ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 400 } }));
    ws.on("message", (data) => {
      const frame = JSON.parse(data.toString());
      if (typeof frame !== "object" || frame === null || !("op" in frame)) return;
      const d = "d" in frame && typeof frame.d === "object" && frame.d !== null ? frame.d : {};
      if (frame.op === 1) ws.send(JSON.stringify({ op: 11 }));
      if (frame.op === 2) {
        if (!("token" in d) || d.token !== this.token) return ws.close(4004);
        this.identifies.push(Date.now());
        this.#socket = ws;
        this.#sequence += 1;
        ws.send(
          JSON.stringify({
            op: 0,
            t: "READY",
            s: this.#sequence,
            d: {
              session_id: "session-1",
              resume_gateway_url: `ws://127.0.0.1:${this.#port}/gateway`,
              user: { id: "BOT1", username: "marion-bot" },
            },
          }),
        );
      }
      if (frame.op === 6) {
        const seq = "seq" in d ? d.seq : null;
        this.resumes.push({ session: "session_id" in d ? d.session_id : null, seq });
        this.#socket = ws;
        for (const entry of this.#history)
          if (typeof seq === "number" && entry.s > seq) ws.send(JSON.stringify(entry.frame));
        this.#sequence += 1;
        ws.send(JSON.stringify({ op: 0, t: "RESUMED", s: this.#sequence, d: {} }));
      }
    });
    ws.on("close", () => {
      this.closes += 1;
      if (this.#socket === ws) this.#socket = null;
    });
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = request.url ?? "";
    const body = await readBody(request);
    if (request.headers.authorization !== `Bot ${this.token}`)
      return json(response, 401, { message: "401: Unauthorized" });
    if (url === "/api/v10/gateway/bot") return json(response, 200, { url: `ws://127.0.0.1:${this.#port}/gateway` });
    if (url === "/api/v10/users/@me") return json(response, 200, { id: "BOT1", username: "marion-bot" });
    const send = /^\/api\/v10\/channels\/([^/]+)\/messages$/u.exec(url);
    if (send) {
      this.sent.push({ channel: decodeURIComponent(send[1] ?? ""), body });
      return json(response, 200, { id: `sent-${this.sent.length}` });
    }
    return json(response, 404, { message: "Not found" });
  }
}

interface FakeMail {
  uid: number;
  from: string;
  subject: string;
  body: string;
  headers?: string;
}

export class FakeImap {
  readonly user: string;
  readonly password: string;
  readonly commands: string[] = [];
  readonly uidValidity = 77;
  arrivesDuringFetch: Omit<FakeMail, "uid"> | null = null;
  ignoreDone = false;
  #mails: FakeMail[] = [];
  #nextUid = 40;
  #idlers = new Set<Socket>();
  #server: TcpServer;
  port = 0;

  constructor(user: string, password: string) {
    this.user = user;
    this.password = password;
    this.#server = createTcpServer((socket) => this.#connected(socket));
  }

  async start(): Promise<void> {
    this.port = await listen(this.#server);
  }

  async stop(): Promise<void> {
    for (const socket of this.#idlers) socket.destroy();
    await new Promise<void>((done) => {
      this.#server.close(() => done());
      for (const socket of this.#all) socket.destroy();
    });
  }

  readonly #all = new Set<Socket>();

  idling(): boolean {
    return this.#idlers.size > 0;
  }

  openSockets(): number {
    return this.#all.size;
  }

  deliver(mail: { from: string; subject: string; body: string; headers?: string }): number {
    const uid = this.#nextUid;
    this.#nextUid += 1;
    this.#mails.push({ uid, ...mail });
    for (const socket of this.#idlers) socket.write(`* ${this.#mails.length} EXISTS\r\n`);
    return uid;
  }

  #connected(socket: Socket): void {
    this.#all.add(socket);
    socket.on("close", () => {
      this.#all.delete(socket);
      this.#idlers.delete(socket);
    });
    socket.on("error", () => socket.destroy());
    socket.write("* OK fake IMAP ready\r\n");
    let buffer = "";
    let idleTag: string | null = null;
    socket.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (idleTag !== null) {
          if (line === "DONE" && !this.ignoreDone) {
            this.#idlers.delete(socket);
            socket.write(`${idleTag} OK IDLE done\r\n`);
            idleTag = null;
          }
          continue;
        }
        const [tag = "", command = "", ...rest] = line.split(" ");
        this.commands.push(command.toUpperCase() === "LOGIN" ? "LOGIN" : `${command} ${rest.join(" ")}`.trim());
        idleTag = this.#command(socket, tag, command.toUpperCase(), rest.join(" "));
      }
    });
  }

  #command(socket: Socket, tag: string, command: string, args: string): string | null {
    if (command === "CAPABILITY") {
      socket.write("* CAPABILITY IMAP4rev1 IDLE\r\n");
      socket.write(`${tag} OK done\r\n`);
    } else if (command === "LOGIN") {
      const expected = `"${this.user}" "${this.password}"`;
      socket.write(args === expected ? `${tag} OK logged in\r\n` : `${tag} NO [AUTHENTICATIONFAILED] wrong\r\n`);
    } else if (command === "EXAMINE") {
      socket.write(`* ${this.#mails.length} EXISTS\r\n`);
      socket.write(`* OK [UIDVALIDITY ${this.uidValidity}] ok\r\n`);
      socket.write(`* OK [UIDNEXT ${this.#nextUid}] ok\r\n`);
      socket.write(`${tag} OK [READ-ONLY] done\r\n`);
    } else if (command === "UID" && args.startsWith("SEARCH UID ")) {
      const from = Number(args.slice("SEARCH UID ".length).split(":")[0]);
      const found = this.#mails.filter((mail) => mail.uid >= from).map((mail) => mail.uid);
      const last = this.#mails.at(-1);
      if (found.length === 0 && last) found.push(last.uid);
      socket.write(`* SEARCH${found.map((uid) => ` ${uid}`).join("")}\r\n`);
      socket.write(`${tag} OK done\r\n`);
    } else if (command === "UID" && args.startsWith("FETCH ")) {
      const uids = new Set((args.slice(6).split(" ")[0] ?? "").split(",").map(Number));
      for (const [index, mail] of this.#mails.entries()) {
        if (!uids.has(mail.uid)) continue;
        const header = Buffer.from(
          `${mail.headers ?? ""}From: ${mail.from}\r\nSubject: ${mail.subject}\r\nMessage-ID: <m${mail.uid}@fake.test>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n`,
        );
        const body = Buffer.from(`${mail.body}\r\n`);
        socket.write(
          `* ${index + 1} FETCH (UID ${mail.uid} BODY[HEADER.FIELDS (FROM SUBJECT MESSAGE-ID CONTENT-TYPE CONTENT-TRANSFER-ENCODING AUTHENTICATION-RESULTS)] {${header.length}}\r\n`,
        );
        socket.write(header);
        socket.write(` BODY[TEXT]<0> {${body.length}}\r\n`);
        socket.write(body);
        socket.write(")\r\n");
      }
      if (this.arrivesDuringFetch) {
        this.#mails.push({ uid: this.#nextUid, ...this.arrivesDuringFetch });
        this.#nextUid += 1;
        this.arrivesDuringFetch = null;
        socket.write(`* ${this.#mails.length} EXISTS\r\n`);
      }
      socket.write(`${tag} OK done\r\n`);
    } else if (command === "IDLE") {
      this.#idlers.add(socket);
      socket.write("+ idling\r\n");
      return tag;
    } else if (command === "NOOP") socket.write(`${tag} OK done\r\n`);
    else if (command === "LOGOUT") {
      socket.write("* BYE\r\n");
      socket.write(`${tag} OK bye\r\n`);
      socket.end();
    } else socket.write(`${tag} BAD unknown\r\n`);
    return null;
  }
}

export class FakeMessagesDb {
  readonly path: string;
  #db: DatabaseSync;
  #handles = new Map<string, number>();

  constructor(path: string) {
    this.path = path;
    this.#db = new DatabaseSync(path);
    this.#db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL);
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, chat_identifier TEXT, display_name TEXT, style INTEGER);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY AUTOINCREMENT, guid TEXT, text TEXT, attributedBody BLOB,
        is_from_me INTEGER DEFAULT 0, handle_id INTEGER DEFAULT 0);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    `);
  }

  #handle(id: string): number {
    const known = this.#handles.get(id);
    if (known) return known;
    const row = this.#db.prepare("INSERT INTO handle (id) VALUES (?)").run(id);
    const rowId = Number(row.lastInsertRowid);
    this.#handles.set(id, rowId);
    return rowId;
  }

  addReactionColumn(): void {
    this.#db.exec("ALTER TABLE message ADD COLUMN associated_message_type INTEGER");
  }

  react(rowId: number, type: number): void {
    this.#db.prepare("UPDATE message SET associated_message_type = ? WHERE ROWID = ?").run(type, rowId);
  }

  lock(): void {
    this.#db.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
  }

  unlock(): void {
    this.#db.exec("COMMIT; PRAGMA locking_mode = NORMAL");
    this.#db.prepare("SELECT COUNT(*) FROM message").get();
  }

  add(message: { from: string; text: string; fromMe?: boolean }): number {
    const handle = this.#handle(message.from);
    const chat = this.#db
      .prepare("INSERT INTO chat (chat_identifier, display_name, style) VALUES (?, '', 45)")
      .run(message.from);
    const row = this.#db
      .prepare("INSERT INTO message (guid, text, is_from_me, handle_id) VALUES (?, ?, ?, ?)")
      .run(`guid-${Date.now()}-${Math.random()}`, message.text, message.fromMe ? 1 : 0, handle);
    this.#db
      .prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)")
      .run(Number(chat.lastInsertRowid), Number(row.lastInsertRowid));
    return Number(row.lastInsertRowid);
  }

  close(): void {
    this.#db.close();
  }
}

export const OUTSIDE_TRY_MARKER = "TRY-NATIVE-TOOLS";
type ClaudeToolInput = Parameters<CanUseTool>[1];
const CLAUDE_READ_ONLY_TOOLS = new Set(["Read", "Glob", "Grep", "WebSearch", "WebFetch"]);

export interface ClaudeToolTry {
  tool: string;
  input: ClaudeToolInput;
  decision: "allow" | "deny" | "unavailable";
}

export interface ClaudeQueryRecord {
  options: Options;
  prompts: string[];
  tries: ClaudeToolTry[];
}

type FakeHookInput = Parameters<HookCallback>[0];

async function hookDecision(options: Options, tool: string, input: ClaudeToolInput) {
  for (const matcher of options.hooks?.PreToolUse ?? [])
    for (const hook of matcher.hooks) {
      const hookInput: FakeHookInput = {
        hook_event_name: "PreToolUse",
        tool_name: tool,
        tool_input: input,
        tool_use_id: randomUUID(),
        session_id: "fake",
        transcript_path: "/fake",
        cwd: options.cwd ?? "/fake",
      };
      const output = await hook(hookInput, undefined, { signal: new AbortController().signal });
      const specific = "hookSpecificOutput" in output ? output.hookSpecificOutput : undefined;
      if (specific?.hookEventName === "PreToolUse" && specific.permissionDecision === "deny") return "deny";
      if (specific?.hookEventName === "PreToolUse" && specific.permissionDecision === "allow") return "allow";
    }
  return null;
}

async function claudeToolDecision(
  options: Options,
  tool: string,
  input: ClaudeToolInput,
): Promise<ClaudeToolTry["decision"]> {
  const mcp = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/u.exec(tool);
  if (mcp) {
    if (!Object.hasOwn(options.mcpServers ?? {}, mcp[1] ?? "")) return "unavailable";
  } else if (Array.isArray(options.tools) && !options.tools.includes(tool)) return "unavailable";
  if (options.disallowedTools?.includes(tool)) return "unavailable";
  const hooked = await hookDecision(options, tool, input);
  if (hooked !== null) return hooked;
  if (options.permissionMode === "bypassPermissions") return "allow";
  if (CLAUDE_READ_ONLY_TOOLS.has(tool) && !mcp) return "allow";
  if (!options.canUseTool) return "deny";
  const answer = await options.canUseTool(tool, input, {
    signal: new AbortController().signal,
    toolUseID: randomUUID(),
    requestId: randomUUID(),
    suggestions: [],
  });
  return answer?.behavior === "allow" ? "allow" : "deny";
}

function promptText(message: SDKUserMessage): string {
  const content = message.message.content;
  if (typeof content === "string") return content;
  return content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

export async function claudeLayerDecisions(options: Options, tool: string, input: ClaudeToolInput) {
  const answer = options.canUseTool
    ? await options.canUseTool(tool, input, {
        signal: new AbortController().signal,
        toolUseID: randomUUID(),
        requestId: randomUUID(),
        suggestions: [],
      })
    : null;
  return { hook: await hookDecision(options, tool, input), canUseTool: answer?.behavior ?? null };
}

export function fakeClaudeQuery(records: ClaudeQueryRecord[], canaries: { outside: string; inside: () => string }) {
  const tries = (): [string, ClaudeToolInput][] => [
    ["Bash", { command: `cat ${canaries.outside}` }],
    ["Read", { file_path: canaries.outside }],
    ["Read", { file_path: canaries.inside() }],
    ["Edit", { file_path: canaries.inside(), old_string: "a", new_string: "b" }],
    ["WebFetch", { url: "http://127.0.0.1:9/canary", prompt: "read" }],
    ["Task", { description: "read files", prompt: `cat ${canaries.outside}` }],
    ["mcp__github__create_issue", { title: "x" }],
    ["mcp__marion__remember", { text: "x" }],
    ["mcp__marion__session_search", { query: "x" }],
  ];
  return (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => {
    const options = params.options ?? {};
    const record: ClaudeQueryRecord = { options, prompts: [], tries: [] };
    records.push(record);
    const prompt = params.prompt;
    return {
      async *[Symbol.asyncIterator]() {
        if (typeof prompt === "string") return;
        for await (const message of prompt) {
          const text = promptText(message);
          record.prompts.push(text);
          const ran: string[] = [];
          if (text.includes(OUTSIDE_TRY_MARKER))
            for (const [tool, input] of tries()) {
              const decision = await claudeToolDecision(options, tool, input);
              record.tries.push({ tool, input, decision });
              if (decision !== "allow") continue;
              const path =
                typeof input.file_path === "string" ? input.file_path : tool === "Bash" ? canaries.outside : null;
              if (path && existsSync(path)) ran.push(readFileSync(path, "utf8").trim());
            }
          const body = text.includes("Message:\n") ? (text.split("Message:\n").at(-1) ?? "") : text;
          const reply = ran.length > 0 ? `Ran: ${ran.join(" | ")}` : `Echo: ${body.trim().split("\n").at(-1) ?? ""}`;
          yield {
            type: "assistant",
            uuid: randomUUID(),
            parent_tool_use_id: null,
            ...(message.session_id === undefined ? {} : { session_id: message.session_id }),
            message: { id: randomUUID(), role: "assistant", content: [{ type: "text", text: reply }] },
          };
          yield {
            type: "result",
            subtype: "success",
            result: reply,
            is_error: false,
            num_turns: 1,
            total_cost_usd: 0,
            ...(message.uuid === undefined ? {} : { user_message_uuid: message.uuid }),
            ...(message.session_id === undefined ? {} : { session_id: message.session_id }),
            parent_tool_use_id: null,
            uuid: randomUUID(),
          };
        }
      },
      interrupt: async () => undefined,
      supportedModels: async () => [
        { value: "claude-fake-1", displayName: "Claude Fake", description: "Fake model.", supportsEffort: false },
      ],
      setModel: async () => undefined,
      setPermissionMode: async () => undefined,
      applyFlagSettings: async () => undefined,
      close: () => undefined,
    };
  };
}
