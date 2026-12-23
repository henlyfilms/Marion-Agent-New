import { type Duplex, duplexPair } from "node:stream";

export interface FakeMail {
  uid: number;
  raw: string | Buffer;
  internalDate?: string;
  fetch?: "expunged" | "refused" | "quoted" | "empty";
}

export interface FakeGmailOptions {
  password?: string | undefined;
  mails?: readonly FakeMail[];
  folders?: readonly string[];
  loginReply?: string;
  greeting?: string;
  dropOn?: string;
  dropOnce?: string;
  slowBody?: { bytes: number; everyMs: number };
  silentOn?: string;
}

const DEFAULT_FOLDERS = [
  '* LIST (\\HasNoChildren) "/" "INBOX"',
  '* LIST (\\HasNoChildren \\Trash) "/" "[Gmail]/Trash"',
  '* LIST (\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"',
  '* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"',
];

export class FakeGmailServer {
  readonly commands: string[] = [];
  readonly options: FakeGmailOptions;
  connections = 0;
  #last: Duplex | null = null;
  open = 0;

  constructor(options: FakeGmailOptions = {}) {
    this.options = options;
  }

  readonly connect = (): Duplex => {
    const [client, server] = duplexPair();
    this.connections += 1;
    this.#last = server;
    this.open += 1;
    client.on("close", () => {
      this.open -= 1;
      server.destroy();
    });
    let buffer = Buffer.alloc(0);
    let waiting: { tag: string; command: string; size: number } | null = null;
    server.on("error", () => undefined);
    server.on("close", () => client.destroy());
    server.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        if (waiting) {
          if (buffer.length < waiting.size + 2) return;
          const literal = buffer.subarray(0, waiting.size).toString("utf8");
          buffer = buffer.subarray(waiting.size + 2);
          const { tag, command } = waiting;
          waiting = null;
          this.#answer(server, tag, `${command}${literal}`);
          continue;
        }
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.subarray(0, end).toString("utf8");
        buffer = buffer.subarray(end + 2);
        const space = line.indexOf(" ");
        const literal = /\{(\d+)\}$/u.exec(line);
        if (literal) {
          waiting = {
            tag: line.slice(0, space),
            command: line.slice(space + 1, literal.index),
            size: Number(literal[1]),
          };
          server.write("+ go\r\n");
        } else this.#answer(server, line.slice(0, space), line.slice(space + 1));
      }
    });
    server.write(`${this.options.greeting ?? "* OK Gimap ready"}\r\n`);
    return client;
  };

  say(line: string): void {
    this.#last?.write(`${line}\r\n`);
  }

  #answer(server: Duplex, tag: string, command: string): void {
    this.commands.push(command);
    const { dropOn, silentOn, password, loginReply, folders = DEFAULT_FOLDERS, mails = [] } = this.options;
    const { dropOnce } = this.options;
    const dropsNow = dropOnce !== undefined && command.startsWith(dropOnce);
    if (dropsNow) delete this.options.dropOnce;
    if (dropsNow || (dropOn && command.startsWith(dropOn))) {
      server.destroy();
      return;
    }
    if (silentOn && command.startsWith(silentOn)) return;
    if (command.startsWith("LOGIN")) {
      const accepted = password === undefined || command.endsWith(`"${password}"`);
      const reply = loginReply ?? (accepted ? "OK done" : "NO [AUTHENTICATIONFAILED] Invalid credentials (Failure)");
      server.write(`${tag} ${reply}\r\n`);
    } else if (command.startsWith("LIST")) server.write(`${folders.join("\r\n")}\r\n${tag} OK done\r\n`);
    else if (command.startsWith("EXAMINE")) server.write(`* ${mails.length} EXISTS\r\n${tag} OK [READ-ONLY] done\r\n`);
    else if (command.startsWith("UID SEARCH"))
      server.write(`* SEARCH ${mails.map((mail) => mail.uid).join(" ")}\r\n${tag} OK done\r\n`);
    else if (command.startsWith("UID FETCH")) void this.#fetch(server, tag, command, mails);
    else server.write(`${tag} OK done\r\n`);
  }

  async #fetch(server: Duplex, tag: string, command: string, mails: readonly FakeMail[]): Promise<void> {
    const [, , list = ""] = command.split(" ");
    const size = Number(/<0\.(\d+)>/u.exec(command)?.[1] ?? 0);
    const wanted = new Set(list.split(",").map(Number));
    const found = mails.filter((candidate) => wanted.has(candidate.uid) && candidate.fetch !== "expunged");
    for (const mail of found) {
      const start = `* 1 FETCH (UID ${mail.uid} INTERNALDATE "${mail.internalDate ?? "05-Dec-2026 10:00:00 +0000"}"`;
      if (size === 0) server.write(`${start})\r\n`);
      else if (mail.fetch === "empty") server.write(`${start} BODY[]<0> NIL)\r\n`);
      else if (mail.fetch === "quoted")
        server.write(`${start} BODY[]<0> "${mail.raw.toString().replace(/["\\]/gu, "\\$&")}")\r\n`);
      else if (mail.fetch !== "refused") {
        const body = Buffer.from(mail.raw).subarray(0, size);
        server.write(`${start} BODY[]<0> {${body.length}}\r\n`);
        await this.#sendBody(server, body);
        server.write(")\r\n");
      }
    }
    const refused = size > 0 && found.some((mail) => mail.fetch === "refused");
    if (!server.destroyed)
      server.write(refused ? `${tag} NO Some messages could not be FETCHed (Failure)\r\n` : `${tag} OK done\r\n`);
  }

  async #sendBody(server: Duplex, body: Buffer): Promise<void> {
    const { slowBody } = this.options;
    const bytes = slowBody?.bytes ?? Math.max(1, body.length);
    for (let at = 0; at < body.length && !server.destroyed; at += bytes) {
      if (slowBody) await new Promise((resolve) => setTimeout(resolve, slowBody.everyMs));
      if (!server.destroyed) server.write(body.subarray(at, at + bytes));
    }
  }
}
