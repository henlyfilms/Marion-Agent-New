import { describe, expect, it } from "vitest";
import {
  hostShortcutForEvent,
  isAllowedMarionAgentHostOrigin,
  matchesToggleShortcut,
  parseMarionAgentHostMessage,
  parseMarionAgentStartupOpenRequest,
  postponeFocusWhileHidden,
  resolveMarionAgentHostOrigin,
  setShownByMarionAgent,
  type ToggleShortcut,
} from "./marionAgentHostBridge";

function keyEvent(init: Partial<KeyboardEvent> & { key: string; code: string }): KeyboardEvent {
  return {
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    target: null,
    ...init,
  } as KeyboardEvent;
}

const commandShiftM: ToggleShortcut = {
  code: "KeyM",
  ctrl: false,
  alt: false,
  shift: true,
  meta: true,
};

describe("matchesToggleShortcut", () => {
  it("matches the exact chord", () => {
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(true);
  });

  it("ignores other modifiers and other keys", () => {
    expect(
      matchesToggleShortcut(keyEvent({ key: "m", code: "KeyM", metaKey: true }), commandShiftM),
    ).toBe(false);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true, altKey: true }),
        commandShiftM,
      ),
    ).toBe(false);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(false);
  });

  it("follows a rebound chord", () => {
    const rebound: ToggleShortcut = {
      code: "KeyJ",
      ctrl: true,
      alt: true,
      shift: false,
      meta: false,
    };
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "j", code: "KeyJ", ctrlKey: true, altKey: true }),
        rebound,
      ),
    ).toBe(true);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true }),
        rebound,
      ),
    ).toBe(false);
  });

  it("uses the typed letter on other keyboard layouts", () => {
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "Semicolon", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(true);
  });
});

describe("parseMarionAgentHostMessage", () => {
  it("accepts a deep link to one thread and trims its fields", () => {
    expect(
      parseMarionAgentHostMessage({
        type: "marion-code:open-thread",
        workspaceRoot: " /work/app ",
        threadId: " thread-1 ",
      }),
    ).toEqual({
      type: "marion-code:open-thread",
      workspaceRoot: "/work/app",
      threadId: "thread-1",
    });
  });

  it("refuses a deep link with a missing, empty or oversized field", () => {
    const base = { type: "marion-code:open-thread", workspaceRoot: "/work/app", threadId: "t" };
    expect(parseMarionAgentHostMessage({ ...base, threadId: undefined })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...base, threadId: "   " })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...base, threadId: 7 })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...base, threadId: "t".repeat(513) })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...base, workspaceRoot: "" })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...base, workspaceRoot: "/".repeat(4097) })).toBeNull();
  });

  it("keeps the existing messages and drops unknown or malformed ones", () => {
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:open-workspace", workspaceRoot: "/work" }),
    ).toEqual({ type: "marion-code:open-workspace", workspaceRoot: "/work" });
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:set-theme", appearance: "soft" }),
    ).toEqual({
      type: "marion-code:set-theme",
      appearance: "soft",
    });
    expect(
      parseMarionAgentHostMessage({
        type: "marion-code:pick-folder-result",
        requestId: "r",
        path: "",
      }),
    ).toEqual({ type: "marion-code:pick-folder-result", requestId: "r", path: null });
    expect(parseMarionAgentHostMessage({ type: "marion-code:focus" })).toEqual({
      type: "marion-code:focus",
    });
    expect(parseMarionAgentHostMessage({ type: "marion-code:set-shown", shown: true })).toEqual({
      type: "marion-code:set-shown",
      shown: true,
    });
    expect(parseMarionAgentHostMessage({ type: "marion-code:set-shown" })).toBeNull();
    const hint = { type: "marion-code:phone-project-hint", text: "Test hint" };
    expect(parseMarionAgentHostMessage(hint)).toEqual(hint);
    expect(parseMarionAgentHostMessage({ ...hint, text: "" })).toBeNull();
    expect(parseMarionAgentHostMessage({ ...hint, text: "x".repeat(513) })).toBeNull();
    expect(
      parseMarionAgentHostMessage({
        type: "marion-code:set-toggle-shortcut",
        shortcut: commandShiftM,
      }),
    ).toEqual({ type: "marion-code:set-toggle-shortcut", shortcut: commandShiftM });
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:set-theme", appearance: "neon" }),
    ).toBeNull();
    expect(parseMarionAgentHostMessage({ type: "marion-code:open-workspace" })).toBeNull();
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:run-command", command: "ls" }),
    ).toBeNull();
    expect(parseMarionAgentHostMessage("marion-code:focus")).toBeNull();
    expect(parseMarionAgentHostMessage(null)).toBeNull();
  });
});

describe("answers about the sessions of the desktop apps", () => {
  const answer = { type: "marion-code:external-sessions-result", requestId: "one" };

  it("reads a value or an error", () => {
    expect(parseMarionAgentHostMessage({ ...answer, ok: true, value: { any: 1 } })).toEqual({
      ...answer,
      ok: true,
      value: { any: 1 },
    });
    expect(parseMarionAgentHostMessage({ ...answer, ok: false, error: " Busy " })).toEqual({
      ...answer,
      ok: false,
      error: "Busy",
    });
    expect(parseMarionAgentHostMessage({ ...answer, ok: false, error: 5 })).toEqual({
      ...answer,
      ok: false,
      error: null,
    });
  });

  it("refuses an answer without a request or a result", () => {
    expect(parseMarionAgentHostMessage({ ...answer, requestId: "", ok: true })).toBeNull();
    expect(parseMarionAgentHostMessage(answer)).toBeNull();
  });
});

describe("focus while Marion Agent hides the page", () => {
  it("keeps the last focus request until the page shows", () => {
    const asked: string[] = [];
    setShownByMarionAgent(false);
    expect(postponeFocusWhileHidden(() => asked.push("first"))).toBe(true);
    expect(postponeFocusWhileHidden(() => asked.push("last"))).toBe(true);
    expect(asked).toEqual([]);
    setShownByMarionAgent(true);
    expect(asked).toEqual(["last"]);
    expect(postponeFocusWhileHidden(() => asked.push("now"))).toBe(false);
    setShownByMarionAgent(true);
    expect(asked).toEqual(["last"]);
  });
});

describe("host shortcuts", () => {
  const commandComma: ToggleShortcut = {
    code: "Comma",
    ctrl: false,
    alt: false,
    shift: false,
    meta: true,
  };
  const commandSlash: ToggleShortcut = {
    code: "Slash",
    ctrl: false,
    alt: false,
    shift: false,
    meta: true,
  };
  const shortcuts = [
    { command: "openSettings", shortcut: commandComma },
    { command: "showShortcuts", shortcut: commandSlash },
  ] as const;

  it("accepts the Marion Agent shortcut list and refuses unknown commands", () => {
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:set-host-shortcuts", shortcuts }),
    ).toEqual({
      type: "marion-code:set-host-shortcuts",
      shortcuts,
    });
    expect(
      parseMarionAgentHostMessage({
        type: "marion-code:set-host-shortcuts",
        shortcuts: [{ command: "runCommand", shortcut: commandComma }],
      }),
    ).toBeNull();
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:set-host-shortcuts", shortcuts: "all" }),
    ).toBeNull();
  });

  it("finds the Marion Agent command for a pressed chord", () => {
    expect(
      hostShortcutForEvent(keyEvent({ key: ",", code: "Comma", metaKey: true }), shortcuts),
    ).toBe("openSettings");
    expect(
      hostShortcutForEvent(keyEvent({ key: "/", code: "Slash", metaKey: true }), shortcuts),
    ).toBe("showShortcuts");
    expect(hostShortcutForEvent(keyEvent({ key: "/", code: "Slash" }), shortcuts)).toBeNull();
  });
});

describe("the request to open model prices", () => {
  it("accepts a model or no model", () => {
    expect(
      parseMarionAgentHostMessage({
        type: "marion-code:open-usage-prices",
        model: " acme-coder-1 ",
      }),
    ).toEqual({ type: "marion-code:open-usage-prices", model: "acme-coder-1" });
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:open-usage-prices", model: null }),
    ).toEqual({
      type: "marion-code:open-usage-prices",
      model: null,
    });
  });

  it("refuses a model that is not text", () => {
    expect(
      parseMarionAgentHostMessage({ type: "marion-code:open-usage-prices", model: 42 }),
    ).toBeNull();
  });
});

describe("parseMarionAgentStartupOpenRequest", () => {
  it("reads a thread deep link from the embed URL", () => {
    expect(
      parseMarionAgentStartupOpenRequest(
        "?embedded=marion-agent&openThread=t-1&openWorkspace=%2Fwork%2Fapp",
      ),
    ).toEqual({ kind: "thread", workspaceRoot: "/work/app", threadId: "t-1" });
  });

  it("opens the workspace when the thread is absent or not valid", () => {
    expect(parseMarionAgentStartupOpenRequest("?openWorkspace=%2Fwork")).toEqual({
      kind: "workspace",
      workspaceRoot: "/work",
    });
    expect(parseMarionAgentStartupOpenRequest("?openWorkspace=%2Fwork&openThread=")).toEqual({
      kind: "workspace",
      workspaceRoot: "/work",
    });
  });

  it("opens the model price editor from the embed URL", () => {
    expect(
      parseMarionAgentStartupOpenRequest("?openUsagePrices=1&usagePriceModel=%20acme-coder-1%20"),
    ).toEqual({ kind: "usage-prices", model: "acme-coder-1" });
    expect(parseMarionAgentStartupOpenRequest("?openUsagePrices=1")).toEqual({
      kind: "usage-prices",
      model: null,
    });
  });

  it("ignores a thread without a workspace", () => {
    expect(parseMarionAgentStartupOpenRequest("?openThread=t-1")).toBeNull();
    expect(parseMarionAgentStartupOpenRequest("")).toBeNull();
  });
});

describe("resolveMarionAgentHostOrigin", () => {
  it("uses the parent origin the browser reports", () => {
    expect(
      resolveMarionAgentHostOrigin({ ancestorOrigins: ["marion-app://app"], search: "" }),
    ).toBe("marion-app://app");
    expect(
      resolveMarionAgentHostOrigin({ ancestorOrigins: ["http://localhost:5173"], search: "" }),
    ).toBe("http://localhost:5173");
  });

  it("refuses a declared origin that differs from the parent origin", () => {
    expect(
      resolveMarionAgentHostOrigin({
        ancestorOrigins: ["http://localhost:5173"],
        search: "?hostOrigin=marion-app%3A%2F%2Fapp",
      }),
    ).toBeNull();
    expect(
      resolveMarionAgentHostOrigin({
        ancestorOrigins: ["marion-app://app"],
        search: "?hostOrigin=marion-app%3A%2F%2Fapp",
      }),
    ).toBe("marion-app://app");
  });

  it("uses the declared origin only where the browser reports no parent origins", () => {
    expect(
      resolveMarionAgentHostOrigin({
        ancestorOrigins: undefined,
        search: "?hostOrigin=http%3A%2F%2F127.0.0.1%3A5173",
      }),
    ).toBe("http://127.0.0.1:5173");
    expect(resolveMarionAgentHostOrigin({ ancestorOrigins: undefined, search: "" })).toBeNull();
    expect(
      resolveMarionAgentHostOrigin({
        ancestorOrigins: [],
        search: "?hostOrigin=marion-app%3A%2F%2Fapp",
      }),
    ).toBeNull();
  });

  it("refuses every origin that is not the Marion Agent host", () => {
    expect(
      resolveMarionAgentHostOrigin({ ancestorOrigins: ["https://example.com"], search: "" }),
    ).toBeNull();
    expect(resolveMarionAgentHostOrigin({ ancestorOrigins: ["null"], search: "" })).toBeNull();
    expect(isAllowedMarionAgentHostOrigin("*")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("marion-app://other")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("https://localhost:5173")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("http://localhost.example.com")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("http://localhost:5173/path")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("http://[::1]:5173")).toBe(true);
  });

  it("accepts the paired phone app only on the same Tailscale name and another port", () => {
    const page = { protocol: "https:", hostname: "mac.example.ts.net", port: "10445" };
    expect(
      resolveMarionAgentHostOrigin({
        ancestorOrigins: ["https://mac.example.ts.net:10443"],
        search: "",
        page,
      }),
    ).toBe("https://mac.example.ts.net:10443");
    expect(isAllowedMarionAgentHostOrigin("https://mac.example.ts.net:10443", page)).toBe(true);
    expect(isAllowedMarionAgentHostOrigin("https://mac.example.ts.net:10443")).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("https://mac.example.ts.net:10445", page)).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("https://other.example.ts.net:10443", page)).toBe(false);
    expect(isAllowedMarionAgentHostOrigin("http://mac.example.ts.net:10443", page)).toBe(false);
    expect(
      isAllowedMarionAgentHostOrigin("https://mac.example.ts.net:10443", {
        ...page,
        protocol: "http:",
      }),
    ).toBe(false);
  });
});

describe("the space for the window buttons", () => {
  const parse = (controls: unknown) =>
    parseMarionAgentHostMessage({ type: "marion-code:set-window-controls", controls });

  it("accepts sane distances", () => {
    expect(parse({ left: 76, right: 0, height: 36 })).toEqual({
      type: "marion-code:set-window-controls",
      controls: { left: 76, right: 0, height: 36 },
    });
  });

  it("refuses everything else", () => {
    expect(parse(undefined)).toBeNull();
    expect(parse({ left: -1, right: 0, height: 36 })).toBeNull();
    expect(parse({ left: 5000, right: 0, height: 36 })).toBeNull();
    expect(parse({ left: Number.NaN, right: 0, height: 36 })).toBeNull();
    expect(parse({ left: "76px", right: 0, height: 36 })).toBeNull();
  });
});
