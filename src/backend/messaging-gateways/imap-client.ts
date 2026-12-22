import type { Duplex } from "node:stream";
import { GatewayHttpError } from "./gateway-driver";

const MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const EXISTS = /^\* \d+ EXISTS/u;
const LITERAL = /\{(\d+)\}$/u;

export interface ImapResponse {
  text: string;
  literals: Buffer[];
}

export interface ImapResult {
  status: "OK" | "NO" | "BAD";
  text: string;
  untagged: ImapResponse[];
}

export function imapQuote(value: string): string {
  if (/[\r\n\0]/u.test(value)) throw new GatewayHttpError("refused");
  return `"${value.replace(/\\/gu, "\\\\").replace(/"/gu, '\\"')}"`;
}

export class ImapConnection {
  readonly #stream: Duplex;
  #buffer = Buffer.alloc(0);
  #partial: ImapResponse | null = null;
  #literalLeft: number | null = null;
  #ready: ImapResponse[] = [];
  #waiter: (() => void) | null = null;
  #closed: GatewayHttpError | null = null;
  #tag = 0;
  #newMail = false;

  constructor(stream: Duplex) {
    this.#stream = stream;
    stream.on("data", (chunk: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      if (this.#buffer.length > MAX_BUFFER_BYTES) {
        this.#fail(new GatewayHttpError("server"));
        stream.destroy();
        return;
      }
      this.#parse();
    });
    stream.on("error", () => this.#fail(new GatewayHttpError("network")));
    stream.on("close", () => this.#fail(new GatewayHttpError("network")));
  }

  #fail(error: GatewayHttpError): void {
    this.#closed ??= error;
    this.#wake();
  }

  #wake(): void {
    const waiter = this.#waiter;
    this.#waiter = null;
    waiter?.();
  }

  #parse(): void {
    for (;;) {
      const partial = this.#partial;
      if (partial && this.#literalLeft !== null) {
        if (this.#buffer.length < this.#literalLeft) return;
        partial.literals.push(Buffer.from(this.#buffer.subarray(0, this.#literalLeft)));
        partial.text += `\u0000${partial.literals.length - 1}`;
        this.#buffer = this.#buffer.subarray(this.#literalLeft);
        this.#literalLeft = null;
        continue;
      }
      const end = this.#buffer.indexOf("\r\n");
      if (end < 0) return;
      const line = this.#buffer.subarray(0, end).toString("utf8");
      this.#buffer = this.#buffer.subarray(end + 2);
      const response = partial ?? { text: "", literals: [] };
      const literal = LITERAL.exec(line);
      if (literal) {
        const size = Number(literal[1]);
        if (size > MAX_BUFFER_BYTES) {
          this.#fail(new GatewayHttpError("server"));
          this.#stream.destroy();
          return;
        }
        response.text += line.slice(0, literal.index);
        this.#literalLeft = size;
        this.#partial = response;
        continue;
      }
      response.text += line;
      this.#partial = null;
      if (EXISTS.test(response.text)) this.#newMail = true;
      this.#ready.push(response);
      this.#wake();
    }
  }

  async next(signal: AbortSignal): Promise<ImapResponse> {
    for (;;) {
      const ready = this.#ready.shift();
      if (ready) return ready;
      if (this.#closed) throw this.#closed;
      if (signal.aborted) throw new GatewayHttpError("network");
      await new Promise<void>((resolve) => {
        const abort = () => resolve();
        signal.addEventListener("abort", abort, { once: true });
        this.#waiter = () => {
          signal.removeEventListener("abort", abort);
          resolve();
        };
      });
    }
  }

  get newMail(): boolean {
    return this.#newMail;
  }

  clearNewMail(): void {
    this.#newMail = false;
  }

  write(line: string): void {
    if (this.#closed) throw this.#closed;
    this.#stream.write(`${line}\r\n`);
  }

  async command(command: string, signal: AbortSignal): Promise<ImapResult> {
    this.#tag += 1;
    const tag = `m${this.#tag}`;
    this.write(`${tag} ${command}`);
    return this.finish(tag, signal);
  }

  async start(command: string, signal: AbortSignal): Promise<string> {
    this.#tag += 1;
    const tag = `m${this.#tag}`;
    this.write(`${tag} ${command}`);
    for (;;) {
      const response = await this.next(signal);
      if (response.text.startsWith("+")) return tag;
      if (response.text.startsWith(`${tag} `)) throw new GatewayHttpError("server");
    }
  }

  async finish(tag: string, signal: AbortSignal, onUntagged?: (response: ImapResponse) => void): Promise<ImapResult> {
    const untagged: ImapResponse[] = [];
    for (;;) {
      const response = await this.next(signal);
      if (response.text.startsWith(`${tag} `)) {
        const rest = response.text.slice(tag.length + 1);
        const status = rest.startsWith("OK") ? "OK" : rest.startsWith("NO") ? "NO" : "BAD";
        return { status, text: rest, untagged };
      }
      untagged.push(response);
      onUntagged?.(response);
    }
  }

  logout(): void {
    if (!this.#closed) this.#stream.write("m0 LOGOUT\r\n");
  }

  close(): void {
    this.#stream.destroy();
  }
}
