import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTcpServer, type Socket, type Server as TcpServer } from "node:net";
import { DatabaseSync } from "node:sqlite";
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
    this.base = `http://127.0.0.1:${this.#port}/api`;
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
        app ? { ok: true, url: `ws://127.0.0.1:${this.#port}/socket` } : { ok: false, error: "invalid_auth" },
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
          if (line === "DONE") {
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
