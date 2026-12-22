import { describe, expect, it } from "vitest";
import { decodeTaskTeachDraft, decodeTaskTeachState } from "../../preload/task-teach-decoding";
import { scrubTeachTarget, teachParameter, teachPathMatches, teachUrl } from "./teach-fields";
import { teachKeyAction } from "./teach-keys";
import { linuxTeachKey } from "./teach-observers";
import { TaskTeachRecorder } from "./teach-recorder";
import { teachClickApproval, teachKeepLockedApprovals } from "./teach-safety";

const CANARY = "CANARY-7d1f9c";

function recorder(maxSteps = 200, maxDurationMs = 60_000) {
  let now = 1_000;
  const clock = {
    advance: (ms: number) => {
      now += ms;
    },
  };
  return { clock, recorder: new TaskTeachRecorder({ now: () => now, maxSteps, maxDurationMs }) };
}

describe("task teach recorder", () => {
  it("records tabs, clicks, fields and keys without the typed text", () => {
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    teach.record({ kind: "open", surface: "browser", tab: 0, url: `https://shop.test/orders?q=${CANARY}#x` });
    teach.record({ kind: "click", surface: "browser", tab: 0, target: { role: "textbox", name: "Email", css: "#e" } });
    teach.record({
      kind: "type",
      surface: "browser",
      tab: 0,
      target: { role: "textbox", name: "Email", css: "#e" },
      field: { label: "Email", inputType: "email" },
    });
    teach.record({
      kind: "type",
      surface: "browser",
      tab: 0,
      target: { role: "textbox", name: "Password", css: "#p" },
      field: { label: "Password", inputType: "password" },
    });
    teach.record({ kind: "key", surface: "browser", tab: 0, key: "Enter", submits: true });
    teach.record({ kind: "key", surface: "browser", tab: 0, key: "a", inField: true });
    teach.record({ kind: "tab", surface: "browser", tab: 1, action: "new" });
    teach.record({ kind: "open", surface: "browser", tab: 1, url: "https://shop.test/help" });
    const draft = teach.stop(true);
    expect(draft?.steps.map((step) => step.kind)).toEqual(["open", "type", "type", "key", "tab", "open"]);
    expect(draft?.parameters).toEqual([
      { name: "email", label: "Email", type: "email" },
      { name: "password", label: "Password", type: "secret" },
    ]);
    expect(draft?.steps.at(3)).toMatchObject({ kind: "key", key: "Enter", approval: "submit" });
    expect(JSON.stringify(draft)).not.toContain(CANARY);
    expect(draft?.steps.at(0)).toMatchObject({ url: "https://shop.test/orders" });
  });

  it("merges scrolls, replaces a click by its select and keeps the landing path", () => {
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    teach.record({ kind: "scroll", surface: "browser", deltaX: 0, deltaY: 100 });
    teach.record({ kind: "scroll", surface: "browser", deltaX: 0, deltaY: 50 });
    teach.record({ kind: "click", surface: "browser", target: { role: "combobox", name: "Size", css: "#s" } });
    teach.record({
      kind: "select",
      surface: "browser",
      target: { role: "combobox", name: "Size", css: "#s" },
      option: "Large",
    });
    teach.record({ kind: "click", surface: "browser", target: { role: "link", name: "Next", css: "a" } });
    teach.record({
      kind: "open",
      surface: "browser",
      url: "https://shop.test/items/4f9a0c2e-11aa-4b55-9e01-123456789abc",
    });
    const steps = teach.stop(true)?.steps ?? [];
    expect(steps.map((step) => step.kind)).toEqual(["scroll", "select", "click", "open"]);
    expect(steps[0]).toMatchObject({ deltaY: 150 });
    expect(steps[2]).toMatchObject({ expect: { path: "/items/:id" } });
  });

  it("pauses, undoes and stops at the step and time limits", () => {
    const { recorder: teach, clock } = recorder(2, 10_000);
    teach.start("browser", "agent-1");
    teach.pause();
    teach.record({ kind: "click", surface: "browser", target: { role: "button", name: "Ignored" } });
    expect(teach.state()).toMatchObject({ phase: "paused", steps: [] });
    clock.advance(20_000);
    teach.resume();
    expect(teach.state().limit).toBeNull();
    teach.record({ kind: "click", surface: "browser", target: { role: "button", name: "One" } });
    teach.record({ kind: "click", surface: "browser", target: { role: "button", name: "Two" } });
    expect(teach.state().limit).toBe("steps");
    teach.record({ kind: "click", surface: "browser", target: { role: "button", name: "Three" } });
    expect(teach.state().steps).toHaveLength(2);
    teach.undo();
    expect(teach.state()).toMatchObject({ limit: null, steps: [{ target: { name: "One" } }] });
    clock.advance(10_001);
    expect(teach.checkTime().limit).toBe("time");
    teach.stop(false);
    expect(teach.state().phase).toBe("idle");
  });

  it("refuses a second recording and drops the parameter of an undone field", () => {
    const { recorder: teach } = recorder();
    expect(teach.start("linux", "agent-1")).toBe(true);
    expect(teach.start("browser", "agent-2")).toBe(false);
    teach.record({ kind: "type", surface: "linux", target: { x: 4, y: 5 }, field: {} });
    expect(teach.state().parameters).toEqual([{ name: "text_1", label: "Text 1", type: "text" }]);
    teach.undo();
    expect(teach.state().parameters).toEqual([]);
  });
});

describe("a recording that reaches a limit of the contract", () => {
  function delivered(teach: TaskTeachRecorder) {
    expect(decodeTaskTeachState(teach.state())).toEqual(teach.state());
    const draft = decodeTaskTeachDraft(teach.stop(true));
    if (!draft) throw new Error("The recording is missing.");
    return draft;
  }

  it("splits a long scroll and keeps the full distance", () => {
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    for (let count = 0; count < 84; count += 1)
      teach.record({ kind: "scroll", surface: "browser", tab: 0, deltaX: -5, deltaY: 1_200 });
    teach.record({ kind: "scroll", surface: "browser", tab: 0, deltaX: 0, deltaY: 250_000 });
    const steps = delivered(teach).steps.flatMap((step) => (step.kind === "scroll" ? [step] : []));
    expect(steps.map((step) => step.deltaY)).toEqual([100_000, 100_000, 100_000, 50_800]);
    expect(steps.reduce((sum, step) => sum + step.deltaX, 0)).toBe(-420);
  });

  it("stops at the step limit when one scroll is longer than the steps that are left", () => {
    const { recorder: teach } = recorder(3);
    teach.start("browser", "agent-1");
    teach.record({ kind: "scroll", surface: "browser", tab: 0, deltaX: 0, deltaY: 900_000 });
    expect(teach.state().limit).toBe("steps");
    expect(delivered(teach).steps).toHaveLength(3);
  });

  it("shows a gap for a field above the limit and still records the known fields", () => {
    const { recorder: teach } = recorder();
    const type = (number: number) =>
      teach.record({
        kind: "type",
        surface: "browser",
        tab: 0,
        target: { css: `#f${number}` },
        field: { label: `Row ${number}` },
      });
    teach.start("browser", "agent-1");
    for (let number = 1; number <= 42; number += 1) type(number);
    type(1);
    const draft = delivered(teach);
    expect(draft.parameters).toHaveLength(40);
    expect(draft.steps.slice(39)).toEqual([
      expect.objectContaining({ kind: "type", target: { css: "#f40" } }),
      expect.objectContaining({ kind: "gap", reason: "typing" }),
      expect.objectContaining({ kind: "type", target: { css: "#f1" } }),
    ]);
  });

  it("shows a gap for a control that it cannot name", () => {
    const { recorder: teach } = recorder();
    teach.start("mac", "agent-1");
    teach.record({ kind: "app", surface: "mac", app: "Notes" });
    teach.record({ kind: "type", surface: "mac", target: {}, field: { inputType: "password" } });
    teach.record({ kind: "check", surface: "mac", target: {}, checked: true });
    teach.record({ kind: "select", surface: "mac", target: { css: "a".repeat(2_001) }, option: "Large" });
    const draft = delivered(teach);
    expect(draft.steps.map((step) => (step.kind === "gap" ? step.reason : step.kind))).toEqual([
      "app",
      "typing",
      "hidden",
    ]);
    expect(draft.parameters).toEqual([]);
  });

  it("shows a gap for the work in a tab above the limit", () => {
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    for (const tab of [19, 20, 21]) {
      teach.record({ kind: "tab", surface: "browser", tab, action: "new" });
      teach.record({ kind: "open", surface: "browser", tab, url: "https://shop.test/help" });
    }
    teach.record({ kind: "tab", surface: "browser", tab: 0, action: "switch" });
    expect(delivered(teach).steps.map((step) => step.kind)).toEqual(["tab", "open", "gap", "tab"]);
  });
});

describe("task teach keys", () => {
  it("records named keys and shortcuts, and marks keys that cannot be repeated", () => {
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    const key = (value: string, inField = false, submits: boolean | null = false) =>
      teach.record({ kind: "key", surface: "browser", tab: 0, key: value, inField, submits });
    key("ArrowDown");
    key("Control+s");
    key("Meta+Shift+z");
    key("Backspace");
    key("Backspace", true);
    key("Control+a", true);
    key("Control+Enter", true);
    key("x");
    key("y");
    key("Unidentified");
    key("Shift");
    const steps = teach.stop(true)?.steps ?? [];
    expect(
      steps.map((step) => (step.kind === "key" ? step.key : step.kind === "gap" ? `gap:${step.reason}` : "")),
    ).toEqual(["ArrowDown", "Control+s", "Meta+Shift+z", "Backspace", "Control+Enter", "gap:typing", "gap:key"]);
    expect(steps[3]).toMatchObject({ approval: "deletion" });
    expect(steps[4]).toMatchObject({ approval: "submit" });
  });

  it("treats Option and AltGr characters as typing and never keeps them", () => {
    expect(teachKeyAction("Alt+@", true)).toBe("typing");
    expect(teachKeyAction("Alt+@", false)).toBe("gap-typing");
    expect(teachKeyAction("Alt+Shift+l", false)).toBe("gap-typing");
    expect(teachKeyAction("Control+Alt+@", true)).toBe("typing");
    expect(teachKeyAction("Meta+Alt+i", false)).toBe("step");
    expect(teachKeyAction("Control+s", false)).toBe("step");
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    teach.record({ kind: "key", surface: "browser", tab: 0, key: "Alt+@", inField: false, submits: false });
    teach.record({ kind: "key", surface: "browser", tab: 0, key: "Control+Alt+€", inField: false, submits: false });
    const draft = teach.stop(true);
    expect(draft?.steps.map((step) => step.kind)).toEqual(["gap"]);
    expect(JSON.stringify(draft)).not.toMatch(/@|€/u);
  });

  it("keeps edit keys with a modifier in the field, and records function keys there", () => {
    expect(teachKeyAction("Alt+Backspace", true)).toBe("typing");
    expect(teachKeyAction("Meta+Backspace", true)).toBe("typing");
    expect(teachKeyAction("Alt+ArrowLeft", true)).toBe("typing");
    expect(teachKeyAction("Shift+Home", true)).toBe("typing");
    expect(teachKeyAction("F5", true)).toBe("step");
    expect(teachKeyAction("Alt+ArrowLeft", false)).toBe("step");
    const { recorder: teach } = recorder();
    teach.start("browser", "agent-1");
    const target = { role: "textbox", name: "Title", css: "#t" };
    teach.record({ kind: "type", surface: "browser", tab: 0, target, field: { label: "Title" } });
    for (const key of ["Alt+Backspace", "Meta+Backspace", "Alt+ArrowLeft", "F5"])
      teach.record({ kind: "key", surface: "browser", tab: 0, key, inField: true, submits: false });
    const steps = teach.stop(true)?.steps ?? [];
    expect(steps.map((step) => (step.kind === "key" ? step.key : step.kind))).toEqual(["type", "F5"]);
  });

  it("asks before a Linux press and a Linux Enter by default", () => {
    const { recorder: teach } = recorder();
    teach.start("linux", "agent-1");
    teach.record({ kind: "click", surface: "linux", target: { x: 4, y: 5, fingerprint: "00ff00ff00ff00ff" } });
    teach.record({ kind: "key", surface: "linux", key: linuxTeachKey("Return") });
    teach.record({ kind: "key", surface: "linux", key: linuxTeachKey("ctrl+s") });
    const steps = teach.stop(true)?.steps ?? [];
    expect(steps).toMatchObject([
      { kind: "click", approval: "unnamed" },
      { kind: "key", key: "Enter", approval: "unnamed" },
      { kind: "key", key: "Control+s" },
    ]);
  });
});

describe("task teach fields", () => {
  it("marks spending, sending and submit presses for approval", () => {
    expect(teachClickApproval({ name: "Place order" }, false)).toBe("spending");
    expect(teachClickApproval({ name: "Delete file" }, false)).toBe("deletion");
    expect(teachClickApproval({ name: "Send message" }, false)).toBe("external-send");
    expect(teachClickApproval({ name: "Next" }, false)).toBeNull();
    expect(teachClickApproval({ name: "Next" }, true)).toBe("submit");
    expect(teachClickApproval({ text: "Senden" }, false)).toBe("external-send");
    expect(teachClickApproval({}, false)).toBe("unnamed");
    expect(teachClickApproval({}, false, true)).toBeNull();
  });

  it("keeps the approval of a delete or send step when the review takes it away", () => {
    expect(
      teachKeepLockedApprovals({ id: "s1", surface: "browser", kind: "click", target: { name: "Delete file" } }),
    ).toMatchObject({ approval: "deletion" });
    expect(
      teachKeepLockedApprovals({ id: "s2", surface: "browser", kind: "click", target: { name: "Next" } }),
    ).not.toHaveProperty("approval");
  });

  it("finds secret fields from type, autocomplete and words", () => {
    const taken = new Set<string>();
    expect(teachParameter({ autocomplete: "one-time-code", label: "Code" }, taken, "x").type).toBe("secret");
    expect(teachParameter({ autocomplete: "cc-number", label: "Number" }, taken, "x").type).toBe("secret");
    expect(teachParameter({ label: "CVC" }, taken, "x").type).toBe("secret");
    expect(teachParameter({ label: "First name" }, new Set(["first_name"]), "x").name).toBe("first_name_2");
  });

  it("drops emails and secrets from targets and codes from paths", () => {
    expect(scrubTeachTarget({ name: "Mail me@example.com", css: "#me@example.com", role: "link" })).toEqual({
      role: "link",
    });
    expect(teachUrl("https://a.test/u/me@example.com/settings?x=1")).toEqual({
      url: "https://a.test/u/:id/settings",
      path: "/u/:id/settings",
    });
    expect(teachPathMatches("/u/:id/settings", "/u/42abc/settings")).toBe(true);
    expect(teachPathMatches("/u/:id/settings", "/u/42abc/other")).toBe(false);
  });
});
