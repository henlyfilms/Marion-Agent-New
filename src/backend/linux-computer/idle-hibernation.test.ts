import { describe, expect, it } from "vitest";
import { IDLE_HIBERNATE_MS } from "./computer-rules";
import { IdleHibernation } from "./idle-hibernation";

const MINUTE = 60_000;

function clock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const sweep = (
  idle: IdleHibernation,
  now: number,
  running: string[],
  options: { alwaysOn?: string[]; busy?: string[] } = {},
) =>
  idle.due({
    running,
    now,
    alwaysOn: (agentId) => options.alwaysOn?.includes(agentId) ?? false,
    busy: (agentId) => options.busy?.includes(agentId) ?? false,
  });

describe("IdleHibernation", () => {
  it("waits 20 minutes after the last tool use", () => {
    expect(IDLE_HIBERNATE_MS).toBe(20 * MINUTE);
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(19 * MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual([]);
    time.advance(MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual(["a"]);
  });

  it("restarts the wait on each use", () => {
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(15 * MINUTE);
    idle.touch("a", time.now());
    time.advance(15 * MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual([]);
    time.advance(5 * MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual(["a"]);
  });

  it("never stops an always-on computer", () => {
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(3 * IDLE_HIBERNATE_MS);
    expect(sweep(idle, time.now(), ["a"], { alwaysOn: ["a"] })).toEqual([]);
  });

  it("does not stop a computer while a tool call runs, and counts from its end", () => {
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(25 * MINUTE);
    expect(sweep(idle, time.now(), ["a"], { busy: ["a"] })).toEqual([]);
    time.advance(19 * MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual([]);
    time.advance(MINUTE);
    expect(sweep(idle, time.now(), ["a"])).toEqual(["a"]);
  });

  it("gives a computer that it did not start a full wait from the first sweep", () => {
    const time = clock();
    const idle = new IdleHibernation();
    expect(sweep(idle, time.now(), ["old"])).toEqual([]);
    time.advance(IDLE_HIBERNATE_MS - 1);
    expect(sweep(idle, time.now(), ["old"])).toEqual([]);
    time.advance(1);
    expect(sweep(idle, time.now(), ["old"])).toEqual(["old"]);
  });

  it("forgets a computer that stopped, so a restart waits again", () => {
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(30 * MINUTE);
    expect(sweep(idle, time.now(), [])).toEqual([]);
    expect(sweep(idle, time.now(), ["a"])).toEqual([]);
  });

  it("decides each computer alone", () => {
    const time = clock();
    const idle = new IdleHibernation();
    idle.touch("a", time.now());
    time.advance(10 * MINUTE);
    idle.touch("b", time.now());
    time.advance(10 * MINUTE);
    expect(sweep(idle, time.now(), ["a", "b"])).toEqual(["a"]);
  });
});
