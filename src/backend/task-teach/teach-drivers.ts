import type { BrowserTab, BrowserTarget, TaskTeachStep, TaskTeachTarget } from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { BrowserOperationError } from "../browser-effects";
import type { ComputerFailed, ComputerRuntimeShape } from "../linux-computer/computer-runtime";
import type { DynamicToolCallParams, DynamicToolResult } from "../protocol";
import { teachPathMatches } from "./teach-fields";
import { teachLinuxProbe } from "./teach-linux-probe";
import { xdotoolKey } from "./teach-observers";
import type { TaskTeachActStep, TaskTeachDriver, TaskTeachSelector } from "./teach-replay";
import type { TaskTeachLive } from "./teach-safety";

const FIND_TIMEOUT_MS = 1_500;
const ACT_TIMEOUT_MS = 10_000;
const LOAD_TIMEOUT_MS = 20_000;
const REACH_TIMEOUT_MS = 10_000;
const RECAPTURE_TIMEOUT_MS = 1_500;
const POPUP_TIMEOUT_MS = 5_000;
const POLL_MS = 100;
const BROWSER_NAMESPACE = "marion_browser";

export interface TeachBrowserHost {
  open(
    url: string,
    ownerThreadId: string | null,
    ownerAgentId: string | null,
    focus?: boolean,
  ): Effect.Effect<BrowserTab, BrowserOperationError>;
  shareTab(tabId: string, target: { agentId: string; threadId: string }): void;
  handleDynamicTool(params: DynamicToolCallParams): Effect.Effect<DynamicToolResult, BrowserOperationError>;
  listTabs(): BrowserTab[];
  teachTargetUsed(tabId: string, since: number): TaskTeachTarget | null;
  teachIdentity(tabId: string, target: BrowserTarget, timeoutMs: number): Effect.Effect<TaskTeachLive | null>;
  teachEnterSubmits(tabId: string): Effect.Effect<boolean | null>;
}

function browserTargetOf(selector: TaskTeachSelector): BrowserTarget {
  switch (selector.kind) {
    case "testId":
    case "id":
    case "css":
      return { kind: "css", selector: selector.css };
    case "role":
      return { kind: "role", role: selector.role, ...(selector.name ? { name: selector.name, exact: true } : {}) };
    case "text":
      return { kind: "text", text: selector.text, exact: true };
    case "point":
      return { kind: "point", x: selector.x, y: selector.y };
  }
}

function pathOf(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

export interface TeachBrowserSession {
  readonly threadId: string;
  readonly tabs: Map<number, string>;
  before?: ReadonlySet<string>;
}

export function teachBrowserDriver(
  host: TeachBrowserHost,
  agentId: string,
  session: TeachBrowserSession,
): TaskTeachDriver {
  let sequence = 0;
  const call = (tool: string, args: DynamicToolCallParams["arguments"]) =>
    host
      .handleDynamicTool({
        namespace: BROWSER_NAMESPACE,
        tool,
        arguments: args,
        ownerAgentId: agentId,
        threadId: session.threadId,
        turnId: session.threadId,
        callId: `${session.threadId}:${++sequence}`,
      })
      .pipe(
        Effect.map((result) => result.success),
        Effect.orElseSucceed(() => false),
      );
  const tabOf = (index: number | undefined) => session.tabs.get(index ?? 0) ?? null;
  const waitFor = <A>(read: () => A | null, timeoutMs: number) =>
    Effect.gen(function* () {
      for (let waited = 0; waited <= timeoutMs; waited += POLL_MS) {
        const value = read();
        if (value !== null) return value;
        yield* Effect.sleep(POLL_MS);
      }
      return null;
    });
  const actArguments = (step: TaskTeachActStep, target: BrowserTarget, value: string | null, tabId: string) => {
    switch (step.kind) {
      case "click":
        return { tool: "click", args: { tabId, target, timeoutMs: ACT_TIMEOUT_MS } };
      case "type":
        return { tool: "type", args: { tabId, target, text: value ?? "", mode: "replace", timeoutMs: ACT_TIMEOUT_MS } };
      case "select":
        return { tool: "select_option", args: { tabId, target, values: [step.option], timeoutMs: ACT_TIMEOUT_MS } };
      case "check":
        return { tool: "set_checked", args: { tabId, target, checked: step.checked, timeoutMs: ACT_TIMEOUT_MS } };
    }
  };
  return {
    surface: "browser",
    place: (tab) => tabOf(tab),
    open: (step) =>
      Effect.gen(function* () {
        const index = step.tab ?? 0;
        const known = session.tabs.get(index);
        if (known) return yield* call("navigate", { tabId: known, url: step.url, timeoutMs: LOAD_TIMEOUT_MS });
        const opened = yield* host.open(step.url, null, agentId, false).pipe(Effect.option);
        if (opened._tag === "None") return false;
        session.tabs.set(index, opened.value.id);
        host.shareTab(opened.value.id, { agentId, threadId: session.threadId });
        return yield* call("wait_for", { tabId: opened.value.id, state: "load", timeoutMs: LOAD_TIMEOUT_MS });
      }),
    tab: (step) =>
      Effect.gen(function* () {
        const index = step.tab ?? 0;
        if (step.action === "new") return true;
        if (step.action === "switch") return session.tabs.has(index);
        if (session.tabs.has(index)) return true;
        const known = new Set(session.tabs.values());
        const before = session.before ?? known;
        const popup = yield* waitFor(
          () =>
            host.listTabs().find((tab) => tab.ownerAgentId === agentId && !before.has(tab.id) && !known.has(tab.id)) ??
            null,
          POPUP_TIMEOUT_MS,
        );
        if (!popup) return false;
        session.tabs.set(index, popup.id);
        host.shareTab(popup.id, { agentId, threadId: session.threadId });
        return true;
      }),
    find: (step, selector) =>
      Effect.gen(function* () {
        const tabId = tabOf(step.tab);
        if (!tabId || selector.kind === "point") return null;
        const target = browserTargetOf(selector);
        if (!(yield* call("wait_for", { tabId, target, timeoutMs: FIND_TIMEOUT_MS }))) return null;
        return yield* host.teachIdentity(tabId, target, FIND_TIMEOUT_MS);
      }),
    submits: (step) => {
      const tabId = tabOf(step.tab);
      return tabId ? host.teachEnterSubmits(tabId) : Effect.succeed(null);
    },
    app: () => Effect.succeed(false),
    act: (step, selector, value) => {
      const tabId = tabOf(step.tab);
      if (!tabId) return Effect.succeed(false);
      const { tool, args } = actArguments(step, browserTargetOf(selector), value, tabId);
      session.before = new Set(host.listTabs().map((tab) => tab.id));
      return call(tool, args);
    },
    key: (step) => {
      const tabId = tabOf(step.tab);
      return tabId ? call("press", { tabId, key: step.key, timeoutMs: ACT_TIMEOUT_MS }) : Effect.succeed(false);
    },
    scroll: (step) => {
      const tabId = tabOf(step.tab);
      return tabId
        ? call("scroll", { tabId, deltaX: step.deltaX, deltaY: step.deltaY, timeoutMs: ACT_TIMEOUT_MS })
        : Effect.succeed(false);
    },
    reached: (tab, path) =>
      Effect.gen(function* () {
        const tabId = tabOf(tab);
        if (!tabId) return false;
        const found = yield* waitFor(() => {
          const current = host.listTabs().find((entry) => entry.id === tabId);
          const now = current ? pathOf(current.url) : null;
          return now !== null && teachPathMatches(path, now) ? true : null;
        }, REACH_TIMEOUT_MS);
        return found === true;
      }),
    recapture: (step, since) => {
      const tabId = tabOf(step.tab);
      return tabId ? waitFor(() => host.teachTargetUsed(tabId, since), RECAPTURE_TIMEOUT_MS) : Effect.succeed(null);
    },
  };
}

export function teachLinuxDriver(runtime: ComputerRuntimeShape, agentId: string): TaskTeachDriver {
  const done = <E>(effect: Effect.Effect<void, E>) =>
    effect.pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  const ready = runtime.ensure(agentId).pipe(Effect.asVoid);
  const point = (step: TaskTeachStep) =>
    "target" in step && step.target?.x !== undefined && step.target.y !== undefined
      ? { x: step.target.x, y: step.target.y }
      : null;
  return {
    surface: "linux",
    place: () => null,
    open: () => Effect.succeed(false),
    tab: () => Effect.succeed(true),
    find: (_step, selector) =>
      selector.kind === "point"
        ? ready.pipe(
            Effect.andThen(teachLinuxProbe(runtime, agentId, selector.x, selector.y)),
            Effect.map((probe): TaskTeachLive => probe),
            Effect.orElseSucceed(() => null),
          )
        : Effect.succeed(null),
    submits: () => Effect.succeed(null),
    app: () => Effect.succeed(false),
    act: (step, selector, value) => {
      if (selector.kind !== "point") return Effect.succeed(false);
      const press = runtime.click(agentId, { x: selector.x, y: selector.y, button: "left", double: false });
      const work: Effect.Effect<void, ComputerFailed> =
        step.kind === "type" ? press.pipe(Effect.andThen(runtime.type(agentId, value ?? ""))) : press;
      return done(ready.pipe(Effect.andThen(work)));
    },
    key: (step) => done(ready.pipe(Effect.andThen(runtime.key(agentId, xdotoolKey(step.key))))),
    scroll: (step) => {
      const at = point(step) ?? { x: 0, y: 0 };
      return done(
        ready.pipe(
          Effect.andThen(
            runtime.scroll(agentId, {
              ...at,
              direction: step.deltaY >= 0 ? "down" : "up",
              amount: Math.max(1, Math.min(20, Math.round(Math.abs(step.deltaY)))),
            }),
          ),
        ),
      );
    },
    reached: () => Effect.succeed(true),
    recapture: () => Effect.succeed(null),
  };
}
