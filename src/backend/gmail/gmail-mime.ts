import { GMAIL_LIMITS } from "@marion/contracts/ipc";
import { cleanMailText, cutMailText, htmlToText } from "./gmail-html";

const MAX_DEPTH = 10;
const MAX_PARTS = 200;
const MAX_HEADER_CHARACTERS = 256 * 1024;
const MAX_FIELD_CHARACTERS = 4_000;
const MAX_BOUNDARY_CHARACTERS = 200;
const ENCODED_WORD = /=\?([^?\s]{1,64})\?([bBqQ])\?([^?\r\n]{0,1024})\?=/gu;
const ASCII_TEXT = /^\p{ASCII}*$/u;
const BASE64_CHUNK = /[^=]+=*/gu;
const BASE64_PADDING_INSIDE = /=[^=\s]|=\s+[^=\s]/u;
const HEX_ESCAPE = /%([0-9A-Fa-f]{2})/gu;
const EXTENDED_PREFIX = /^[^']*'[^']*'/u;
const MAX_PARAMETER_PARTS = 50;
const ONE_ADDRESS = /^[^\s@<>,;:()\\"]+@[^\s@<>,;:()\\"]+$/u;
const ONE_COMMENT = /^\s*(?:\([^()<>@\\,;]*\)\s*)?$/u;
const QUOTED_TEXT = /"(?:[^"\\]|\\.)*"/gu;
const HEX_BYTE = /^[0-9A-Fa-f]{2}$/u;
const HTML_SHARE_OF_PLAIN = 0.25;
const READ_CHARACTERS = GMAIL_LIMITS.text + 4;

export interface MailContent {
  headerText: string;
  messageId: string;
  subject: string;
  from: { address: string; name: string };
  oneSender: boolean;
  date: string;
  text: string;
  cut: boolean;
  complete: boolean;
}

interface Reading {
  readonly source: string;
  readonly truncated: boolean;
  parts: number;
  cut: boolean;
}

interface PartText {
  plain: string;
  html: string;
}

interface Part {
  start: number;
  end: number;
  closed: boolean;
}

function utf8(binary: string): string {
  return Buffer.from(binary, "latin1").toString("utf8");
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
  const label = charset.split("*")[0]?.trim().toLowerCase() ?? "";
  if (label !== "" && label !== "us-ascii" && label !== "ascii") {
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {}
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    const wasCut = Buffer.byteLength(text, "utf8") < bytes.length;
    if (!wasCut || !ASCII_TEXT.test(text)) return text;
  } catch {}
  return new TextDecoder("windows-1252").decode(bytes);
}

function quotedPrintable(text: string): Uint8Array {
  const bytes = Buffer.alloc(text.length);
  let length = 0;
  let at = 0;
  while (at < text.length) {
    if (text[at] !== "=") {
      bytes[length] = text.charCodeAt(at);
      length += 1;
      at += 1;
      continue;
    }
    const hex = text.slice(at + 1, at + 3);
    if (HEX_BYTE.test(hex)) {
      bytes[length] = Number.parseInt(hex, 16);
      length += 1;
      at += 3;
      continue;
    }
    let end = at + 1;
    while (text[end] === " " || text[end] === "\t") end += 1;
    if (text[end] === "\r") end += 1;
    if (text[end] === "\n") {
      at = end + 1;
      continue;
    }
    if (end >= text.length) break;
    bytes[length] = 0x3d;
    length += 1;
    at += 1;
  }
  return bytes.subarray(0, length);
}

function base64(body: string): Uint8Array {
  if (!BASE64_PADDING_INSIDE.test(body)) return Buffer.from(body, "base64");
  return Buffer.concat(Array.from(body.matchAll(BASE64_CHUNK), ([chunk]) => Buffer.from(chunk, "base64")));
}

function decodeBody(body: string, encoding: string, charset: string): string {
  const kind = withoutComments(encoding).text.trim().split(/[\s;]/u)[0]?.toLowerCase() ?? "";
  if (kind === "base64") return decodeCharset(base64(body), charset);
  if (kind === "quoted-printable") return decodeCharset(quotedPrintable(body), charset);
  return decodeCharset(Buffer.from(body, "latin1"), charset);
}

export function decodeMailWords(value: string): string {
  let text = "";
  let end = 0;
  let pending: { charset: string; bytes: Uint8Array[] } | null = null;
  const flush = () => {
    if (pending) text += decodeCharset(Buffer.concat(pending.bytes), pending.charset);
    pending = null;
  };
  for (const match of value.matchAll(ENCODED_WORD)) {
    const [whole, charset = "", kind = "", data = ""] = match;
    const between = value.slice(end, match.index);
    if (between.trim() !== "" || pending?.charset !== charset.toLowerCase()) flush();
    if (between.trim() !== "" || end === 0) text += between;
    const bytes = kind.toLowerCase() === "b" ? Buffer.from(data, "base64") : quotedPrintable(data.replaceAll("_", " "));
    pending ??= { charset: charset.toLowerCase(), bytes: [] };
    pending.bytes.push(bytes);
    end = match.index + whole.length;
  }
  flush();
  return cleanMailText(text + value.slice(end)).trim();
}

class HeaderFields {
  readonly #values = new Map<string, string[]>();
  readonly #cut = new Set<string>();

  constructor(text: string) {
    for (const line of text.replace(/\r?\n[ \t]/gu, " ").split(/\r?\n/u)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1, colon + 1 + MAX_FIELD_CHARACTERS).trim();
      if (line.length > colon + 1 + MAX_FIELD_CHARACTERS) this.#cut.add(name);
      const values = this.#values.get(name);
      if (values) values.push(value);
      else this.#values.set(name, [value]);
    }
  }

  get(name: string): string {
    return this.#values.get(name)?.[0] ?? "";
  }

  isWholeAndSingle(name: string): boolean {
    return this.#values.get(name)?.length === 1 && !this.#cut.has(name);
  }
}

function outsideQuotes(text: string, wanted: string, from = 0): number {
  let quoted = false;
  for (let at = from; at < text.length; at += 1) {
    const char = text[at];
    if (char === "\\" && quoted) at += 1;
    else if (char === '"') quoted = !quoted;
    else if (char === wanted && !quoted) return at;
  }
  return -1;
}

function headerParameters(header: string): ReadonlyMap<string, string> {
  const parameters = new Map<string, string>();
  let at = outsideQuotes(header, ";");
  while (at >= 0) {
    const next = outsideQuotes(header, ";", at + 1);
    const field = header.slice(at + 1, next < 0 ? undefined : next);
    const equals = field.indexOf("=");
    const name = field.slice(0, Math.max(0, equals)).trim().toLowerCase();
    if (name !== "" && !parameters.has(name)) {
      const value = field.slice(equals + 1).trim();
      parameters.set(name, value.startsWith('"') ? value.slice(1, value.endsWith('"') ? -1 : undefined) : value);
    }
    at = next;
  }
  return parameters;
}

function parameter(header: string, wanted: string): string {
  const parameters = headerParameters(header);
  const whole = parameters.get(wanted);
  if (whole !== undefined) return whole;
  const encoded = (value: string, first: boolean) =>
    (first ? value.replace(EXTENDED_PREFIX, "") : value).replace(HEX_ESCAPE, (_escape, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  const extended = parameters.get(`${wanted}*`);
  if (extended !== undefined) return encoded(extended, true);
  let joined = "";
  for (let part = 0; part < MAX_PARAMETER_PARTS; part += 1) {
    const plain = parameters.get(`${wanted}*${part}`);
    const escaped = parameters.get(`${wanted}*${part}*`);
    if (plain === undefined && escaped === undefined) break;
    joined += plain ?? encoded(escaped ?? "", part === 0);
  }
  return joined;
}

function withoutComments(header: string): { text: string; comment: string } {
  const start = outsideQuotes(header, "(");
  const end = start < 0 ? -1 : header.indexOf(")", start);
  if (end < 0) return { text: header, comment: "" };
  return { text: `${header.slice(0, start)} ${header.slice(end + 1)}`, comment: header.slice(start + 1, end) };
}

function hasOneSender(written: string, address: string): boolean {
  const bare = written.replace(QUOTED_TEXT, "");
  if (/["\\]/u.test(bare) || !ONE_ADDRESS.test(address)) return false;
  const open = bare.indexOf("<");
  if (open < 0) return !/[,;<>]/u.test(bare);
  const close = bare.indexOf(">", open);
  const name = bare.slice(0, open);
  if (close < 0 || name.includes(">") || (/[,;]/u.test(name) && name.includes("@"))) return false;
  return ONE_COMMENT.test(bare.slice(close + 1));
}

function mailSender(written: string): { from: { address: string; name: string }; alone: boolean } {
  const { text, comment } = withoutComments(written);
  const header = outsideQuotes(written, "<") < 0 ? text : written;
  const open = outsideQuotes(header, "<");
  if (open < 0) {
    const address = cleanMailText(header).trim().toLowerCase();
    return { from: { address, name: decodeMailWords(comment) || address }, alone: hasOneSender(header, address) };
  }
  const close = header.indexOf(">", open);
  const address = cleanMailText(header.slice(open + 1, close < 0 ? undefined : close))
    .trim()
    .toLowerCase();
  const label = header.slice(0, open).trim();
  const name = decodeMailWords(
    label.startsWith('"') && label.endsWith('"') ? label.slice(1, -1).replaceAll('\\"', '"') : label,
  );
  return { from: { address, name: name || address }, alone: hasOneSender(written, address) };
}

function headerEnd(source: string, start: number, end: number): { header: number; body: number } | null {
  if (source.startsWith("\r\n", start)) return { header: start, body: start + 2 };
  if (source.startsWith("\n", start)) return { header: start, body: start + 1 };
  let line = source.indexOf("\n", start);
  while (line >= 0 && line < end) {
    if (source[line + 1] === "\n") return { header: line, body: line + 2 };
    if (source[line + 1] === "\r" && source[line + 2] === "\n") return { header: line, body: line + 3 };
    line = source.indexOf("\n", line + 1);
  }
  return null;
}

function boundaryLine(
  source: string,
  delimiter: string,
  from: number,
  end: number,
): { at: number; after: number } | null {
  let at = source.indexOf(delimiter, from);
  while (at >= 0 && at < end) {
    let after = at + delimiter.length;
    const last = source.startsWith("--", after);
    if (last) after += 2;
    while (source[after] === " " || source[after] === "\t") after += 1;
    if (source[after] === "\r") after += 1;
    const lineStarts = at === 0 || source[at - 1] === "\n";
    if (lineStarts && (after >= source.length || source[after] === "\n")) return { at, after: last ? -1 : after + 1 };
    at = source.indexOf(delimiter, at + 1);
  }
  return null;
}

function splitParts(source: string, start: number, end: number, boundary: string): Part[] {
  const delimiter = `--${boundary}`;
  const parts: Part[] = [];
  let line = boundaryLine(source, delimiter, start, end);
  while (line && line.after >= 0 && parts.length < MAX_PARTS) {
    const next = boundaryLine(source, delimiter, line.after, end);
    parts.push({ start: line.after, end: next ? next.at : end, closed: next !== null });
    line = next;
  }
  return parts;
}

function plainText(text: string): string {
  const lines = text.split(/\r\n|\n|\r/u).map((line) => cleanMailText(line).trim());
  return lines
    .filter((line, index) => line !== "" || lines[index - 1] !== "")
    .join("\n")
    .trim();
}

function prefersHtml(part: PartText): boolean {
  return part.html.length > 0 && part.html.length >= part.plain.length * HTML_SHARE_OF_PLAIN;
}

function chosenText(part: PartText): string {
  return prefersHtml(part) ? part.html : part.plain;
}

const NO_TEXT: PartText = { plain: "", html: "" };

function partText(reading: Reading, headers: HeaderFields, part: Part, depth: number): PartText {
  reading.parts += 1;
  if (depth > MAX_DEPTH || reading.parts > MAX_PARTS) return NO_TEXT;
  const contentType = headers.get("content-type") || "text/plain";
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type.startsWith("multipart/")) return multipartText(reading, contentType, type, part, depth);
  const attached = headers.get("content-disposition").toLowerCase().startsWith("attachment");
  if (attached || !type.startsWith("text/")) return NO_TEXT;
  if (!part.closed && reading.truncated) reading.cut = true;
  if (type !== "text/plain" && type !== "text/html") return NO_TEXT;
  const body = decodeBody(
    reading.source.slice(part.start, part.end),
    headers.get("content-transfer-encoding"),
    parameter(contentType, "charset"),
  );
  return type === "text/html"
    ? { plain: "", html: htmlToText(body, READ_CHARACTERS) }
    : { plain: plainText(body), html: "" };
}

function multipartText(reading: Reading, contentType: string, type: string, part: Part, depth: number): PartText {
  const boundary = parameter(contentType, "boundary");
  if (boundary === "" || boundary.length > MAX_BOUNDARY_CHARACTERS) return NO_TEXT;
  const texts = splitParts(reading.source, part.start, part.end, boundary).map((child): PartText => {
    const closed = child.closed || part.closed;
    const split = headerEnd(reading.source, child.start, child.end);
    if (!split) {
      if (!closed && reading.truncated) reading.cut = true;
      return NO_TEXT;
    }
    const headers = new HeaderFields(
      utf8(reading.source.slice(child.start, split.header).slice(0, MAX_HEADER_CHARACTERS)),
    );
    return partText(reading, headers, { start: split.body, end: child.end, closed }, depth + 1);
  });
  if (type === "multipart/alternative")
    return {
      plain: texts.find((text) => text.plain !== "")?.plain ?? "",
      html: texts.findLast((text) => text.html !== "")?.html ?? "",
    };
  const [only, ...others] = texts.filter((text) => text.plain !== "" || text.html !== "");
  if (others.length === 0) return only ?? NO_TEXT;
  const joined = [only ?? NO_TEXT, ...others];
  const text = joined.map(chosenText).join("\n");
  return joined.some(prefersHtml) ? { plain: "", html: text } : { plain: text, html: "" };
}

export function readMail(raw: Buffer | string, options: { truncated?: boolean } = {}): MailContent {
  const source = (typeof raw === "string" ? Buffer.from(raw, "utf8") : raw).toString("latin1");
  const split = headerEnd(source, 0, source.length) ?? { header: source.length, body: source.length };
  const headerText = utf8(source.slice(0, Math.min(split.header, MAX_HEADER_CHARACTERS)));
  const headers = new HeaderFields(headerText);
  const reading: Reading = { source, truncated: options.truncated === true, parts: 0, cut: false };
  const text = chosenText(partText(reading, headers, { start: split.body, end: source.length, closed: false }, 0));
  const sender = mailSender(headers.get("from"));
  return {
    headerText,
    messageId: headers.get("message-id"),
    subject: decodeMailWords(headers.get("subject")),
    from: sender.from,
    oneSender: sender.alone && headers.isWholeAndSingle("from"),
    date: headers.get("date"),
    text: cutMailText(text, GMAIL_LIMITS.text),
    cut: text.length > GMAIL_LIMITS.text,
    complete: !reading.truncated || (!reading.cut && text !== ""),
  };
}
