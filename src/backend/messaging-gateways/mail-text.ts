const MAX_TEXT = 8_000;

export interface MailHeaders {
  get(name: string): string;
}

export function parseHeaders(text: string): MailHeaders {
  const values = new Map<string, string>();
  const unfolded = text.replace(/\r?\n[ \t]+/gu, " ");
  for (const line of unfolded.split(/\r?\n/u)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!values.has(name)) values.set(name, line.slice(colon + 1).trim());
  }
  return { get: (name) => values.get(name.toLowerCase()) ?? "" };
}

function decodeCharset(bytes: Buffer, charset: string): string {
  const normalized = charset.trim().toLowerCase();
  if (normalized === "iso-8859-1" || normalized === "latin1" || normalized === "us-ascii")
    return bytes.toString("latin1");
  return bytes.toString("utf8");
}

function quotedPrintable(text: string): Buffer {
  const soft = text.replace(/=\r?\n/gu, "");
  const bytes: number[] = [];
  for (let index = 0; index < soft.length; index += 1) {
    const char = soft[index];
    const hex = soft.slice(index + 1, index + 3);
    if (char === "=" && /^[0-9A-Fa-f]{2}$/u.test(hex)) {
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else bytes.push(...Buffer.from(char ?? "", "utf8"));
  }
  return Buffer.from(bytes);
}

export function decodeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/gu, (_match, charset: string, kind: string, data: string) => {
    const bytes = kind.toUpperCase() === "B" ? Buffer.from(data, "base64") : quotedPrintable(data.replace(/_/gu, " "));
    return decodeCharset(bytes, charset);
  });
}

function parameter(header: string, name: string): string {
  const match = new RegExp(`${name}\\s*=\\s*("([^"]*)"|[^;\\s]+)`, "iu").exec(header);
  return match ? (match[2] ?? match[1] ?? "") : "";
}

function decodeBody(body: string, encoding: string, charset: string): string {
  const kind = encoding.trim().toLowerCase();
  if (kind === "base64") return decodeCharset(Buffer.from(body.replace(/\s+/gu, ""), "base64"), charset);
  if (kind === "quoted-printable") return decodeCharset(quotedPrintable(body), charset);
  return body;
}

function plainPart(body: string, contentType: string, encoding: string, depth: number): string | null {
  const type = contentType.toLowerCase();
  if (type.startsWith("multipart/") && depth < 4) {
    const boundary = parameter(contentType, "boundary");
    if (!boundary) return null;
    const parts = body.split(`--${boundary}`).slice(1);
    for (const part of parts) {
      if (part.startsWith("--")) break;
      const split = part.search(/\r?\n\r?\n/u);
      if (split < 0) continue;
      const headers = parseHeaders(part.slice(0, split));
      const text = plainPart(
        part.slice(split).replace(/^\r?\n\r?\n/u, ""),
        headers.get("content-type") || "text/plain",
        headers.get("content-transfer-encoding"),
        depth + 1,
      );
      if (text !== null) return text;
    }
    return null;
  }
  if (type === "" || type.startsWith("text/plain"))
    return decodeBody(body, encoding, parameter(contentType, "charset") || "utf-8");
  return null;
}

export function mailAddress(from: string): { address: string; name: string } {
  const decoded = decodeWords(from);
  const angle = /^(.*)<([^>]+)>\s*$/u.exec(decoded);
  if (angle) {
    const address = (angle[2] ?? "").trim().toLowerCase();
    const name = (angle[1] ?? "").trim().replace(/^"|"$/gu, "");
    return { address, name: name || address };
  }
  const address = decoded.trim().toLowerCase();
  return { address, name: address };
}

export function mailText(headerText: string, bodyText: string): { headers: MailHeaders; text: string } {
  const headers = parseHeaders(headerText);
  const subject = decodeWords(headers.get("subject"));
  const body =
    plainPart(bodyText, headers.get("content-type"), headers.get("content-transfer-encoding"), 0) ??
    "(This mail has no plain text part.)";
  const text = `${subject ? `${subject}\n\n` : ""}${body.trim()}`;
  return { headers, text: text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text };
}
