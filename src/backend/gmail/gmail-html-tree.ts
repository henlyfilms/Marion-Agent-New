export const BLOCK_ELEMENTS: ReadonlySet<string> = new Set(
  "address article aside blockquote body br caption center dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html li main nav ol p pre section tbody tfoot thead title ul".split(
    " ",
  ),
);
const VOID_ELEMENTS = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const FORMATTING_ELEMENTS = new Set("a b big code em font i nobr s small strike strong tt u".split(" "));
const ENDS_PARAGRAPH = new Set(
  "address article aside blockquote center dd div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table ul".split(
    " ",
  ),
);
const TABLE = 4;
const TABLE_RANKS: ReadonlyMap<string, number> = new Map([
  ["td", 1],
  ["th", 1],
  ["tr", 2],
  ["tbody", 3],
  ["thead", 3],
  ["tfoot", 3],
  ["table", TABLE],
]);
const SCOPE_EDGES = new Set(["td", "th", "table", "caption"]);
const ITEM_SIBLINGS: ReadonlyMap<string, readonly string[]> = new Map([
  ["li", ["li"]],
  ["dd", ["dd", "dt"]],
  ["dt", ["dd", "dt"]],
]);
const PASSED_BY_ITEMS = new Set(["address", "div", "p"]);
const MAX_LOOK_BACK = 256;

interface OpenElement {
  name: string;
  hidden: boolean;
}

export class OpenElements {
  readonly #open: OpenElement[] = [];
  #hidden = 0;

  get hidden(): boolean {
    return this.#hidden > 0;
  }

  start(name: string, hidden: boolean): void {
    if (ENDS_PARAGRAPH.has(name)) this.#endParagraph();
    const siblings = ITEM_SIBLINGS.get(name);
    if (siblings) this.#endItem(siblings);
    const rank = tableRank(name);
    if (rank > 0 && rank < TABLE && !this.#toTableLevel(rank)) return;
    if (VOID_ELEMENTS.has(name)) return;
    this.#open.push({ name, hidden });
    if (hidden) this.#hidden += 1;
  }

  end(name: string): boolean {
    if (name === "body" || name === "html") return false;
    const rank = tableRank(name);
    const at = this.#find(
      (open) => open === name,
      rank > 0 ? (open) => tableRank(open) > rank : endsAcrossBlocks(name) ? isScopeEdge : isSpecial,
    );
    const hidden = this.#open[at]?.hidden === true;
    if (FORMATTING_ELEMENTS.has(name)) this.#remove(at);
    else this.#cut(at);
    return hidden;
  }

  #endParagraph(): void {
    this.#cut(this.#find((open) => open === "p", isScopeEdge));
  }

  #endItem(siblings: readonly string[]): void {
    this.#cut(
      this.#find(
        (open) => siblings.includes(open),
        (open) => isSpecial(open) && !PASSED_BY_ITEMS.has(open),
      ),
    );
  }

  #toTableLevel(rank: number): boolean {
    const at = this.#find(
      (open) => tableRank(open) >= rank,
      () => false,
    );
    if (at < 0) return false;
    this.#cut(tableRank(this.#open[at]?.name ?? "") === rank ? at : at + 1);
    return true;
  }

  #find(wanted: (name: string) => boolean, stops: (name: string) => boolean): number {
    const last = Math.max(0, this.#open.length - MAX_LOOK_BACK);
    for (let at = this.#open.length - 1; at >= last; at -= 1) {
      const name = this.#open[at]?.name ?? "";
      if (wanted(name)) return at;
      if (stops(name)) return -1;
    }
    return -1;
  }

  #cut(from: number): void {
    if (from < 0) return;
    while (this.#open.length > from) if (this.#open.pop()?.hidden) this.#hidden -= 1;
  }

  #remove(at: number): void {
    if (at < 0) return;
    const [removed] = this.#open.splice(at, 1);
    if (removed?.hidden) this.#hidden -= 1;
  }
}

function tableRank(name: string): number {
  return TABLE_RANKS.get(name) ?? 0;
}

function endsAcrossBlocks(name: string): boolean {
  return BLOCK_ELEMENTS.has(name) || FORMATTING_ELEMENTS.has(name);
}

function isScopeEdge(name: string): boolean {
  return SCOPE_EDGES.has(name);
}

function isSpecial(name: string): boolean {
  return BLOCK_ELEMENTS.has(name) || tableRank(name) > 0;
}
