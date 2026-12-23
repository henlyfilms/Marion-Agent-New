export const PAGE_CHANNEL = "computer-link:page";

const PAGE_WAIT_MS = 2 * 60_000;

export class ExpectedPages {
  readonly #until = new Map<string, number[]>();

  expect(computerId: string): void {
    this.#until.set(computerId, [...this.#open(computerId), Date.now() + PAGE_WAIT_MS]);
  }

  take(computerId: string, address: unknown): string | null {
    const url = typeof address === "string" ? URL.parse(address) : null;
    if (url?.protocol !== "https:") return null;
    const [used, ...rest] = this.#open(computerId);
    this.#until.set(computerId, rest);
    return used === undefined ? null : url.href;
  }

  forget(computerId: string): void {
    this.#until.delete(computerId);
  }

  #open(computerId: string): number[] {
    return (this.#until.get(computerId) ?? []).filter((until) => until > Date.now());
  }
}
