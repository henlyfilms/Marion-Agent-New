// @vitest-environment node

import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { TailscaleAdapter } from "./tailscale-adapter";
import { TailscaleName } from "./tailscale-name";

type Node = Effect.Success<ReturnType<TailscaleAdapter["node"]>>;

function reader(nodes: Node[]) {
  let reads = 0;
  const node = () =>
    Effect.sync(() => {
      const next = nodes[Math.min(reads, nodes.length - 1)] ?? { kind: "missing" };
      reads += 1;
      return next;
    });
  return { node, reads: () => reads };
}

describe("the Tailscale name of the Mac", () => {
  it("reads the name again when Tailscale comes up after Marion Agent, at most once in five seconds", async () => {
    let now = 1_000;
    const tailscale = reader([{ kind: "offline" }, { kind: "online", dnsName: "mac.example.ts.net" }]);
    const name = new TailscaleName(tailscale.node, () => now);

    expect(await Effect.runPromise(name.refresh())).toBe(false);
    expect(name.value).toBeNull();
    now += 4_999;
    expect(await Effect.runPromise(name.refresh())).toBe(false);
    expect(tailscale.reads()).toBe(1);

    now += 1;
    expect(await Effect.runPromise(name.refresh())).toBe(true);
    expect(name.value).toBe("mac.example.ts.net");
    expect(tailscale.reads()).toBe(2);

    now += 60_000;
    expect(await Effect.runPromise(name.refresh())).toBe(false);
    expect(tailscale.reads()).toBe(2);
  });

  it("keeps a name that the status or the link already read", async () => {
    const tailscale = reader([{ kind: "online", dnsName: "other.example.ts.net" }]);
    const name = new TailscaleName(tailscale.node, () => 0);
    name.set("mac.example.ts.net");
    expect(await Effect.runPromise(name.refresh())).toBe(false);
    expect(name.value).toBe("mac.example.ts.net");
    expect(tailscale.reads()).toBe(0);
  });
});
