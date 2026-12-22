import { GMAIL_LIMITS } from "@marion/contracts/ipc";
import { BLOCK_ELEMENTS, OpenElements } from "./gmail-html-tree";

const LATIN_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ...LATIN_NAMES.split(" ").map((name, index): [string, string] => [name, String.fromCharCode(160 + index)]),
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["euro", "€"],
  ["ndash", "–"],
  ["mdash", "—"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["sbquo", "‚"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["bdquo", "„"],
  ["lsaquo", "‹"],
  ["rsaquo", "›"],
  ["bull", "•"],
  ["hellip", "…"],
  ["trade", "™"],
  ["minus", "−"],
  ["rarr", "→"],
  ["larr", "←"],
  ["check", "✓"],
  ["ensp", " "],
  ["emsp", " "],
  ["thinsp", " "],
  ["Tab", " "],
  ["NewLine", " "],
  ["dollar", "$"],
  ["percnt", "%"],
  ["num", "#"],
  ["commat", "@"],
  ["colon", ":"],
  ["comma", ","],
  ["period", "."],
  ["sol", "/"],
  ["lpar", "("],
  ["rpar", ")"],
  ["zwnj", ""],
  ["zwj", ""],
  ["lrm", ""],
  ["rlm", ""],
]);
const ENTITY = /&(?:#[xX]([0-9a-fA-F]{1,8})|#([0-9]{1,8})|([A-Za-z][A-Za-z0-9]{1,15}))(;?)/gu;
const WITHOUT_SEMICOLON = new Set(["nbsp", "amp", "lt", "gt", "quot", "copy", "reg"]);
const INVISIBLE = /\p{Default_Ignorable_Code_Point}+/gu;
const SPACES = /[\s\p{Cc}]+/gu;
const WINDOWS_1252 = new TextDecoder("windows-1252");

const DROPPED_CONTENT = new Set(["script", "style", "title", "template", "noscript", "textarea", "xml"]);
const TAG_START = /[A-Za-z]/u;
const MAX_ATTRIBUTE_TEXT = 4_000;
const CSS_COMMENT = /\/\*(?:[^*]|\*(?!\/))*(?:\*\/|$)/gu;
const CSS_ESCAPE = /\\(?:([0-9a-f]{1,6})\s?|(.))/gu;
const CSS_IMPORTANT = /!\s*important$/u;

function codePointText(code: number): string {
  if (code >= 0x80 && code <= 0x9f) return WINDOWS_1252.decode(Uint8Array.of(code));
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "\ufffd";
  return String.fromCodePoint(code);
}

function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    ENTITY,
    (whole: string, hex: string | undefined, decimal: string | undefined, name: string | undefined, end: string) => {
      if (hex !== undefined) return codePointText(Number.parseInt(hex, 16));
      if (decimal !== undefined) return codePointText(Number(decimal));
      if (name === undefined || (end === "" && !WITHOUT_SEMICOLON.has(name))) return whole;
      return NAMED_ENTITIES.get(name) ?? whole;
    },
  );
}

export function cleanMailText(text: string): string {
  return text.replace(INVISIBLE, "").replace(SPACES, " ");
}

export function cutMailText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const last = text.charCodeAt(limit - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? limit - 1 : limit);
}

interface Tag {
  name: string;
  closing: boolean;
  hidden: boolean;
  end: number;
}

function cssText(text: string): string {
  return text
    .replace(CSS_ESCAPE, (_whole, hex: string | undefined, char: string | undefined) =>
      hex === undefined ? (char ?? "") : codePointText(Number.parseInt(hex, 16)),
    )
    .toLowerCase();
}

function styleRules(style: string): ReadonlyMap<string, string> {
  const rules = new Map<string, string>();
  const important = new Set<string>();
  for (const rule of style.slice(0, MAX_ATTRIBUTE_TEXT).toLowerCase().replace(CSS_COMMENT, "").split(";")) {
    const colon = rule.indexOf(":");
    if (colon < 0) continue;
    const property = cssText(rule.slice(0, colon).trim());
    const written = rule.slice(colon + 1).trim();
    const wins = CSS_IMPORTANT.test(written);
    if (important.has(property) && !wins) continue;
    if (wins) important.add(property);
    rules.set(property, cssText(written.replace(CSS_IMPORTANT, "").trim()));
  }
  return rules;
}

function hiddenStyle(style: string): boolean {
  const rules = styleRules(style);
  const isZero = (property: string) => Number.parseFloat(rules.get(property) ?? "") === 0;
  const visibility = rules.get("visibility");
  return (
    rules.get("display") === "none" ||
    visibility === "hidden" ||
    visibility === "collapse" ||
    isZero("opacity") ||
    isZero("max-height") ||
    (isZero("height") && !rules.has("min-height") && /^(?:hidden|clip)/u.test(rules.get("overflow") ?? ""))
  );
}

function isSpace(char: string | undefined): boolean {
  return char === " " || char === "\n" || char === "\t" || char === "\r" || char === "\f";
}

function readTag(html: string, start: number): Tag | null {
  const closing = html[start + 1] === "/";
  let at = start + (closing ? 2 : 1);
  const nameStart = at;
  while (at < html.length && !isSpace(html[at]) && html[at] !== ">" && html[at] !== "/") at += 1;
  const name = html.slice(nameStart, Math.min(at, nameStart + 32)).toLowerCase();
  let hidden = false;
  let styled = false;
  while (at < html.length) {
    while (isSpace(html[at]) || html[at] === "/") at += 1;
    if (at >= html.length) return null;
    if (html[at] === ">") return { name, closing, hidden, end: at + 1 };
    const attributeStart = at;
    if (html[at] === "=") at += 1;
    while (at < html.length && !isSpace(html[at]) && html[at] !== "=" && html[at] !== ">" && html[at] !== "/") at += 1;
    const attribute = html.slice(attributeStart, Math.min(at, attributeStart + 32)).toLowerCase();
    while (isSpace(html[at])) at += 1;
    if (html[at] !== "=") {
      if (attribute === "hidden") hidden = true;
      continue;
    }
    at += 1;
    while (isSpace(html[at])) at += 1;
    const quote = html[at];
    let valueStart = at;
    if (quote === '"' || quote === "'") {
      valueStart = at + 1;
      at = html.indexOf(quote, valueStart);
      if (at < 0) return null;
    } else while (at < html.length && !isSpace(html[at]) && html[at] !== ">") at += 1;
    if (attribute === "style" && !styled) {
      styled = true;
      if (hiddenStyle(decodeEntities(html.slice(valueStart, at)))) hidden = true;
    }
    if (attribute === "hidden") hidden = true;
    if (html[at] === quote) at += 1;
  }
  return null;
}

function afterDroppedContent(html: string, from: number, name: string): number {
  const close = new RegExp(`</${name}(?=[\\s/>])`, "giu");
  close.lastIndex = from;
  const match = close.exec(html);
  if (!match) return -1;
  const end = html.indexOf(">", match.index);
  return end < 0 ? -1 : end + 1;
}

type Break = "" | " " | "\t" | "\n";

interface TableRow {
  tableStart: number;
  rowStart: number;
}

class MailTextLayout {
  readonly #pieces: string[] = [];
  readonly #tables: TableRow[] = [];
  readonly #page: TableRow = { tableStart: 0, rowStart: 0 };
  #break: Break = "";
  length = 0;

  #row(): TableRow {
    return this.#tables.at(-1) ?? this.#page;
  }

  write(text: string): void {
    const clean = cleanMailText(text);
    const words = clean.trim();
    if (words === "") {
      if (clean !== "" && this.#break === "") this.#break = " ";
      return;
    }
    if (clean.startsWith(" ") && this.#break === "") this.#break = " ";
    if (this.length > 0 && this.#break !== "") {
      this.#pieces.push(this.#break);
      this.length += 1;
    }
    this.#pieces.push(words);
    this.length += words.length;
    this.#break = clean.endsWith(" ") ? " " : "";
  }

  block(): void {
    if (this.#break !== "\t") this.#break = "\n";
  }

  openTable(): void {
    this.block();
    this.#tables.push({ tableStart: this.length, rowStart: this.length });
  }

  closeTable(): void {
    this.closeRow();
    this.#tables.pop();
  }

  openRow(): void {
    const row = this.#row();
    if (this.length > row.tableStart) this.#break = "\n";
    else this.block();
    row.rowStart = this.length;
  }

  closeRow(): void {
    const row = this.#row();
    if (this.length > row.rowStart) this.#break = "\n";
    else this.block();
    row.rowStart = this.length;
  }

  openCell(): void {
    if (this.length > this.#row().rowStart) this.#break = "\t";
  }

  text(): string {
    return this.#pieces.join("");
  }
}

function layOut(layout: MailTextLayout, tag: Tag): void {
  if (tag.name === "table") {
    if (tag.closing) layout.closeTable();
    else layout.openTable();
  } else if (tag.name === "tr") {
    if (tag.closing) layout.closeRow();
    else layout.openRow();
  } else if (tag.name === "td" || tag.name === "th") {
    if (!tag.closing) layout.openCell();
  } else if (BLOCK_ELEMENTS.has(tag.name)) layout.block();
}

export function htmlToText(html: string, limit: number = GMAIL_LIMITS.text): string {
  const layout = new MailTextLayout();
  const elements = new OpenElements();
  let at = 0;
  while (at < html.length && layout.length < limit) {
    const open = html.indexOf("<", at);
    const textEnd = open < 0 ? html.length : open;
    if (!elements.hidden && textEnd > at) layout.write(decodeEntities(html.slice(at, textEnd)));
    if (open < 0) break;
    const next = html[open + 1] ?? "";
    if (next === "!" || next === "?") {
      const comment = html.startsWith("<!--", open);
      const end = html.indexOf(comment ? "-->" : ">", open + 2);
      if (end < 0) break;
      at = end + (comment ? 3 : 1);
      continue;
    }
    if (!TAG_START.test(next === "/" ? (html[open + 2] ?? "") : next)) {
      if (!elements.hidden) layout.write("<");
      at = open + 1;
      continue;
    }
    const tag = readTag(html, open);
    if (tag === null) break;
    at = tag.end;
    if (!tag.closing && DROPPED_CONTENT.has(tag.name)) {
      at = afterDroppedContent(html, at, tag.name);
      if (at < 0) break;
      continue;
    }
    if (!tag.closing) elements.start(tag.name, tag.hidden);
    const unseen = tag.closing ? elements.end(tag.name) : tag.hidden;
    if (!unseen && !elements.hidden) layOut(layout, tag);
  }
  return cutMailText(layout.text(), limit).trimEnd();
}
