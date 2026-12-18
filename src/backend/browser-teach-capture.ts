import type { TaskTeachTarget } from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { automationContextId, recordValue, type SendCommand } from "./browser-cdp-values";
import type { TaskTeachFieldInfo } from "./task-teach/teach-fields";
import { teachClickApproval } from "./task-teach/teach-safety";

const TEACH_TEXT_CHARACTERS = 160;

export const TEACH_DESCRIBE_SOURCE = `(element) => {
  const text = (value) => (value || "").replace(/\\s+/g, " ").trim().slice(0, ${TEACH_TEXT_CHARACTERS});
  const tag = element.tagName.toLowerCase();
  const type = (element.getAttribute("type") || "").toLowerCase();
  const cssPath = (start) => {
    const parts = [];
    for (let node = start; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\\w-]*$/.test(node.id)) { parts.unshift("#" + node.id); break; }
      let part = node.localName;
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.localName === node.localName);
        if (same.length > 1) part += ":nth-of-type(" + (same.indexOf(node) + 1) + ")";
      }
      parts.unshift(part);
    }
    return parts.join(" > ");
  };
  const editable = element.isContentEditable || tag === "textarea" || (tag === "input" && !["checkbox", "radio", "button", "submit", "reset", "image", "range", "file", "color"].includes(type));
  const labels = text([...(element.labels || [])].map((label) => label.textContent).join(" "));
  const form = element.form || element.closest("form");
  const search = type === "search" || element.getAttribute("role") === "searchbox" || Boolean(element.closest("form[role=search],[role=search]"));
  const choice = tag === "select" ? element.selectedOptions && element.selectedOptions[0] : null;
  return {
    testId: text(element.getAttribute("data-testid") || element.getAttribute("data-test") || element.getAttribute("data-qa")),
    id: text(element.id),
    text: editable || tag === "select" ? "" : text(element.innerText),
    css: cssPath(element),
    tag,
    kind: tag === "select" ? "select" : ["checkbox", "radio"].includes(type) || ["checkbox", "radio", "switch"].includes(element.getAttribute("role") || "") ? "check" : editable ? "text" : "other",
    inputType: type,
    fieldName: text(element.getAttribute("name")),
    placeholder: text(element.getAttribute("placeholder")),
    autocomplete: text(element.getAttribute("autocomplete")),
    label: text(element.getAttribute("aria-label")) || labels,
    checked: ["checkbox", "radio"].includes(type) ? Boolean(element.checked) : element.getAttribute("aria-checked") === "true",
    option: choice ? text(choice.textContent) : "",
    submits: Boolean(form) && !search,
    submitControl: Boolean(form) && !search && ((tag === "button" && (type === "" || type === "submit")) || (tag === "input" && ["submit", "image"].includes(type))),
    secure: tag === "input" && type === "password",
  };
}`;

const FOCUSED_SCRIPT = `(() => {
  const describe = ${TEACH_DESCRIBE_SOURCE};
  let element = document.activeElement;
  while (element && element.shadowRoot && element.shadowRoot.activeElement) element = element.shadowRoot.activeElement;
  if (!element || element === document.body || element === document.documentElement) return null;
  return describe(element);
})()`;

const stateScript = (css: string) => `(() => {
  const element = document.querySelector(${JSON.stringify(css)});
  if (!element) return null;
  return (${TEACH_DESCRIBE_SOURCE})(element);
})()`;

export interface TeachElement {
  kind: "text" | "select" | "check" | "other";
  target: TaskTeachTarget;
  field: TaskTeachFieldInfo;
  checked: boolean;
  option: string;
  submits: boolean;
  submitControl: boolean;
  secure: boolean;
}

function cleanText(value: unknown): string | undefined {
  return isString(value) && value.trim() ? value.trim() : undefined;
}

export function teachElementFrom(value: unknown, role?: string, name?: string): TeachElement | null {
  if (!isDynamicRecord(value)) return null;
  const kind = value.kind === "text" || value.kind === "select" || value.kind === "check" ? value.kind : "other";
  const target: TaskTeachTarget = {};
  const testId = cleanText(value.testId);
  const id = cleanText(value.id);
  const text = cleanText(value.text);
  const css = cleanText(value.css);
  if (role) target.role = role;
  if (name) target.name = name;
  if (testId) target.testId = testId;
  if (id) target.id = id;
  if (text && text.length <= 80) target.text = text;
  if (css) target.css = css;
  const field: TaskTeachFieldInfo = {
    role,
    label: cleanText(value.label) ?? name,
    fieldName: cleanText(value.fieldName),
    placeholder: cleanText(value.placeholder),
    inputType: cleanText(value.inputType),
    autocomplete: cleanText(value.autocomplete),
  };
  return {
    kind,
    target,
    field,
    checked: isBoolean(value.checked) && value.checked,
    option: cleanText(value.option) ?? "",
    submits: value.submits === true,
    submitControl: value.submitControl === true,
    secure: value.secure === true,
  };
}

const evaluate = Effect.fn("Browser.teachEvaluate")(function* (send: SendCommand, expression: string) {
  const contextId = yield* automationContextId(send);
  const result = yield* send("Runtime.evaluate", { expression, contextId, returnByValue: true });
  return recordValue(result.result)?.value;
});

export const readTeachFocus = Effect.fn("Browser.readTeachFocus")(function* (send: SendCommand) {
  return yield* evaluate(send, FOCUSED_SCRIPT);
});

export const readTeachState = Effect.fn("Browser.readTeachState")(function* (send: SendCommand, css: string) {
  return yield* evaluate(send, stateScript(css));
});

export const readTeachScroll = Effect.fn("Browser.readTeachScroll")(function* (send: SendCommand) {
  const value = yield* evaluate(send, "({ x: Math.round(scrollX), y: Math.round(scrollY) })");
  return isDynamicRecord(value) && isNumber(value.x) && isNumber(value.y) ? { x: value.x, y: value.y } : null;
});

function roleOf(value: unknown): "textbox" | "combobox" | "checkbox" | undefined {
  if (!isDynamicRecord(value)) return undefined;
  if (value.kind === "text") return "textbox";
  if (value.kind === "select") return "combobox";
  if (value.kind === "check") return "checkbox";
  return undefined;
}

export function teachFocusElement(value: unknown): TeachElement | null {
  return teachElementFrom(value, roleOf(value), isDynamicRecord(value) ? cleanText(value.label) : undefined);
}

export function teachEnterSubmits(focus: TeachElement | null): boolean {
  if (!focus) return false;
  if (focus.kind === "text") return focus.submits;
  if (focus.kind !== "other") return false;
  return focus.submitControl || teachClickApproval(focus.target, false) !== null;
}
