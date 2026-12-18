import { Effect } from "effect";
import type { TailscaleAdapter } from "./tailscale-adapter";

const NAME_RETRY_MS = 5_000;

export class TailscaleName {
  readonly #node: TailscaleAdapter["node"];
  readonly #now: () => number;
  #name: string | null = null;
  #readAt = Number.NEGATIVE_INFINITY;

  constructor(node: TailscaleAdapter["node"], now: () => number) {
    this.#node = node;
    this.#now = now;
  }

  get value(): string | null {
    return this.#name;
  }

  set(name: string): void {
    this.#name = name;
  }

  refresh(): Effect.Effect<boolean> {
    return Effect.suspend(() => {
      if (this.#name !== null) return Effect.succeed(false);
      const now = this.#now();
      if (now - this.#readAt < NAME_RETRY_MS) return Effect.succeed(false);
      this.#readAt = now;
      return this.#node().pipe(
        Effect.map((node) => {
          if (node.kind !== "online") return false;
          this.#name = node.dnsName;
          return true;
        }),
      );
    });
  }
}
