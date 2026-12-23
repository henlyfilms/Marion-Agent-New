import { GMAIL_LIMITS } from "@marion/contracts/ipc";
import { BLOCK_ELEMENTS, OpenElements, type Shape } from "./gmail-html-tree";

const LATIN_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ...LATIN_NAMES.split(" ").map((name, index): [string, string] => [name, String.fromCharCode(160 + index)]),
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["AMP", "&"],
  ["LT", "<"],
  ["GT", ">"],
  ["QUOT", '"'],
  ["COPY", "©"],
  ["REG", "®"],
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
  ["emsp13", " "],
  ["emsp14", " "],
  ["thinsp", " "],
  ["hairsp", " "],
  ["numsp", " "],
  ["puncsp", " "],
  ["MediumSpace", " "],
  ["NonBreakingSpace", " "],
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
  ["plus", "+"],
  ["equals", "="],
  ["ast", "*"],
  ["lowbar", "_"],
  ["dash", "-"],
  ["hyphen", "-"],
  ["excl", "!"],
  ["quest", "?"],
  ["semi", ";"],
  ["ZeroWidthSpace", ""],
  ["NoBreak", ""],
  ["zwnj", ""],
  ["zwj", ""],
  ["lrm", ""],
  ["rlm", ""],
]);
const ENTITY = /&(?:#[xX]([0-9a-fA-F]{1,8})|#([0-9]{1,8})|([A-Za-z][A-Za-z0-9]{1,15}))(;?)/gu;
const WITHOUT_SEMICOLON = new Set([...LATIN_NAMES.split(" "), ..."amp lt gt quot AMP LT GT QUOT COPY REG".split(" ")]);
const LONGEST_WITHOUT_SEMICOLON = 6;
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
      if (name === undefined) return whole;
      const known = end === "" ? undefined : NAMED_ENTITIES.get(name);
      return known ?? leadingEntity(name + end) ?? whole;
    },
  );
}

function leadingEntity(text: string): string | null {
  for (let length = Math.min(LONGEST_WITHOUT_SEMICOLON, text.length); length > 1; length -= 1) {
    const name = text.slice(0, length);
    if (WITHOUT_SEMICOLON.has(name)) return `${NAMED_ENTITIES.get(name) ?? ""}${text.slice(length)}`;
  }
  return null;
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
  shape: Shape | null;
  holdsItems: boolean;
  end: number;
}

type TagStyle = Pick<Tag, "hidden" | "shape" | "holdsItems">;

const NO_STYLE: TagStyle = { hidden: false, shape: null, holdsItems: false };
const TABLE_ELEMENTS = new Set(["table", "tr", "td", "th"]);
const ELEMENT_SHAPES: ReadonlyMap<string, Shape> = new Map([
  ["details", "block"],
  ["legend", "block"],
  ["optgroup", "block"],
  ["option", "block"],
  ["select", "block"],
  ["summary", "block"],
  ["button", "space"],
  ["img", "space"],
  ["input", "space"],
  ["label", "space"],
  ["sup", "super"],
  ["sub", "sub"],
]);
const BLOCK_DISPLAY =
  /^(?:block|flex|grid|flow-root|list-item|table(?:-row|-row-group|-caption)?|-webkit-(?:box|flex))$/u;
const ITEM_DISPLAY = /^(?:inline-)?(?:flex|grid)$/u;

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

function styleShape(rules: ReadonlyMap<string, string>): Shape | null {
  const display = rules.get("display") ?? "";
  if (BLOCK_DISPLAY.test(display)) return "block";
  if (display === "table-cell") return "cell";
  if (display.startsWith("inline-") || /^(?:left|right)$/u.test(rules.get("float") ?? "")) return "space";
  const align = rules.get("vertical-align");
  if (align === "super" || align === "top" || align === "text-top") return "super";
  return align === "sub" ? "sub" : null;
}

function tagStyle(style: string): TagStyle {
  const rules = styleRules(style);
  return {
    hidden: hiddenStyle(rules),
    shape: styleShape(rules),
    holdsItems: ITEM_DISPLAY.test(rules.get("display") ?? ""),
  };
}

function tagShape(name: string, styled: Shape | null): Shape | null {
  if (TABLE_ELEMENTS.has(name)) return null;
  return BLOCK_ELEMENTS.has(name) ? "block" : (styled ?? ELEMENT_SHAPES.get(name) ?? null);
}

function hiddenStyle(rules: ReadonlyMap<string, string>): boolean {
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
  let style: TagStyle | null = null;
  while (at < html.length) {
    while (isSpace(html[at]) || html[at] === "/") at += 1;
    if (at >= html.length) return null;
    if (html[at] === ">") {
      const { shape, holdsItems, ...rest } = style ?? NO_STYLE;
      return { name, closing, hidden: hidden || rest.hidden, shape: tagShape(name, shape), holdsItems, end: at + 1 };
    }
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
    const quote = html[at] === '"' || html[at] === "'" ? html[at] : undefined;
    let valueStart = at;
    if (quote !== undefined) {
      valueStart = at + 1;
      at = html.indexOf(quote, valueStart);
      if (at < 0) return null;
    } else while (at < html.length && !isSpace(html[at]) && html[at] !== ">") at += 1;
    if (attribute === "style") style ??= tagStyle(decodeEntities(html.slice(valueStart, at)));
    if (attribute === "hidden") hidden = true;
    if (quote !== undefined) at += 1;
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

const LAST_DIGIT = /\d$/u;
const FIRST_DIGIT = /^\d/u;
const CENTS = /^\d{2}$/u;
const WHOLE_AMOUNT = /(?:\p{Sc}|\b(?:USD|EUR|GBP|CAD|AUD|NZD|SGD|INR|CHF)) ?(?:\d{1,3}(?:,\d{3})+|\d+)$/u;
const AMOUNT_CHARACTERS = 40;
const CONTINUES = /(?:\p{Sc}|[.,])$/u;
const CONTINUATION = /^[.,]/u;

interface TableRow {
  tableStart: number;
  rowStart: number;
}

class MailTextLayout {
  readonly #pieces: string[] = [];
  readonly #tables: TableRow[] = [];
  readonly #page: TableRow = { tableStart: 0, rowStart: 0 };
  #break: Break = "";
  #raised: { at: number; cents: boolean } | null = null;
  #afterRaised = false;
  #apart = false;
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
    if (this.#break === "\n" || this.#break === "\t") this.lower();
    const joins = this.#afterRaised && this.#endsWithDigit() && FIRST_DIGIT.test(clean);
    const apart = this.#apart && !CONTINUES.test(this.#pieces.at(-1) ?? "") && !CONTINUATION.test(clean);
    if ((joins || apart || clean.startsWith(" ")) && this.#break === "") this.#break = " ";
    this.#afterRaised = false;
    this.#apart = false;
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

  space(): void {
    this.#apart = true;
  }

  openStyledCell(): void {
    if (this.#break !== "\n") this.#break = "\t";
  }

  closeStyledCell(): void {
    if (this.#break !== "\n") this.#break = " ";
  }

  raise(cents: boolean): void {
    if (this.#raised === null && this.#break === "" && this.#endsWithDigit())
      this.#raised = { at: this.#pieces.length, cents };
  }

  lower(): void {
    const raised = this.#raised;
    this.#raised = null;
    this.#afterRaised = true;
    if (raised === null) return;
    const written = this.#pieces.slice(raised.at).join("");
    const text = written.trim();
    if (!FIRST_DIGIT.test(text)) return;
    const isCents = raised.cents && CENTS.test(text) && WHOLE_AMOUNT.test(this.#endBefore(raised.at));
    const joined = `${isCents ? "." : " "}${text}`;
    this.#pieces.splice(raised.at, this.#pieces.length, joined);
    this.length += joined.length - written.length;
  }

  #endsWithDigit(): boolean {
    return LAST_DIGIT.test(this.#pieces.at(-1) ?? "");
  }

  #endBefore(at: number): string {
    let end = "";
    for (let index = at - 1; index >= 0 && end.length < AMOUNT_CHARACTERS; index -= 1)
      end = (this.#pieces[index] ?? "").slice(-AMOUNT_CHARACTERS) + end;
    return end;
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
    this.lower();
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
  } else layOutShape(layout, tag.shape, tag.closing);
}

function layOutShape(layout: MailTextLayout, shape: Shape | null, closing: boolean): void {
  if (shape === "block") layout.block();
  else if (shape === "space") layout.space();
  else if (shape === "cell") {
    if (closing) layout.closeStyledCell();
    else layout.openStyledCell();
  } else if (shape !== null) {
    if (closing) layout.lower();
    else layout.raise(shape === "super");
  }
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
    let unseen = tag.hidden;
    if (tag.closing) {
      const ended = elements.end(tag.name);
      unseen = ended?.hidden === true;
      tag.shape = ended?.shape ?? (BLOCK_ELEMENTS.has(tag.name) ? "block" : null);
    } else {
      if (tag.shape === null && elements.holdsItems) tag.shape = "space";
      const wasHidden = elements.hidden;
      if (elements.start(tag) && !wasHidden) layout.block();
    }
    if (!unseen && !elements.hidden) layOut(layout, tag);
  }
  return cutMailText(layout.text(), limit).trimEnd();
}
