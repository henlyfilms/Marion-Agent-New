import { type Duplex, duplexPair } from "node:stream";

export interface FakeMail {
  uid: number;
  raw: string | Buffer;
  internalDate?: string;
}

export interface FakeGmailOptions {
  password?: string | undefined;
  mails?: readonly FakeMail[];
  folders?: readonly string[];
  loginReply?: string;
  greeting?: string;
  dropOn?: string;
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
  open = 0;

  constructor(options: FakeGmailOptions = {}) {
    this.options = options;
  }

  readonly connect = (): Duplex => {
    const [client, server] = duplexPair();
    this.connections += 1;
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

  #answer(server: Duplex, tag: string, command: string): void {
    this.commands.push(command);
    const { dropOn, silentOn, password, loginReply, folders = DEFAULT_FOLDERS, mails = [] } = this.options;
    if (dropOn && command.startsWith(dropOn)) {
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
    else if (command.startsWith("UID FETCH")) this.#fetch(server, tag, command, mails);
    else server.write(`${tag} OK done\r\n`);
  }

  #fetch(server: Duplex, tag: string, command: string, mails: readonly FakeMail[]): void {
    const [, , list = ""] = command.split(" ");
    const size = Number(/<0\.(\d+)>/u.exec(command)?.[1] ?? 0);
    const wanted = new Set(list.split(",").map(Number));
    for (const mail of mails.filter((candidate) => wanted.has(candidate.uid))) {
      const body = Buffer.from(mail.raw).subarray(0, size);
      const date = mail.internalDate ?? "05-Dec-2026 10:00:00 +0000";
      server.write(`* 1 FETCH (UID ${mail.uid} INTERNALDATE "${date}" BODY[]<0> {${body.length}}\r\n`);
      server.write(body);
      server.write(")\r\n");
    }
    server.write(`${tag} OK done\r\n`);
  }
}
