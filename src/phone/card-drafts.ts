import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { phoneTransport } from "./transport";

const STORAGE_KEY = "marion:phone-card-drafts";
const KEEP_MS = 7 * 24 * 60 * 60_000;
const SAVE_DELAY_MS = 250;
const CARD_SELECTOR = ".question-prompt-bubble, .ui-block-card, .approval-card";
const FIELD_SELECTOR =
  "textarea, input:not([type]), input[type='text'], input[type='email'], input[type='url'], input[type='number'], input[type='tel'], input[type='search']";
const ANSWERED_SELECTOR = ".ui-block-outcome, .question-prompt-summary";
const CARD_ID_ATTRIBUTE = "data-card-id";
const CARD_ID_LIMIT = 300;

interface SavedField {
  value: string;
  savedAt: number;
}

type SavedFields = Record<string, SavedField>;

type Field = HTMLInputElement | HTMLTextAreaElement;

function readSaved(): SavedFields {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!isDynamicRecord(parsed)) return {};
    const now = Date.now();
    const saved: SavedFields = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (!isDynamicRecord(entry)) continue;
      const { value, savedAt } = entry;
      if (typeof value === "string" && typeof savedAt === "number" && now - savedAt < KEEP_MS)
        saved[key] = { value, savedAt };
    }
    return saved;
  } catch (error) {
    phoneTransport.report("Saved card answers could not be read", error);
    return {};
  }
}

function writeSaved(saved: SavedFields): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch (error) {
    phoneTransport.report("Card answers could not be saved", error);
  }
}

function isField(target: EventTarget | null): target is Field {
  return (
    (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) && target.matches(FIELD_SELECTOR)
  );
}

function cardId(card: Element): string | null {
  const id = card.closest(`[${CARD_ID_ATTRIBUTE}]`)?.getAttribute(CARD_ID_ATTRIBUTE)?.trim() ?? "";
  return id.length > 0 && id.length <= CARD_ID_LIMIT ? id : null;
}

function fieldKey(field: Field): string | null {
  const card = field.closest(CARD_SELECTOR);
  if (!card || field.type === "password" || field.autocomplete.includes("password")) return null;
  const id = cardId(card);
  if (id === null) return null;
  const fields = [...card.querySelectorAll<Field>(FIELD_SELECTOR)];
  const name = field.name || field.getAttribute("aria-label") || field.placeholder || "";
  return `${id}\u0000${name}\u0000${fields.indexOf(field)}`;
}

function setNativeValue(field: Field, value: string): void {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export interface CardDrafts {
  saveNow: () => void;
}

export function installCardDrafts(): CardDrafts {
  let saved = readSaved();
  let timer = 0;
  const pending = new Map<string, string>();

  const flush = () => {
    timer = 0;
    saved = readSaved();
    for (const [key, value] of pending) {
      if (value === "") delete saved[key];
      else saved[key] = { value, savedAt: Date.now() };
    }
    pending.clear();
    writeSaved(saved);
  };

  document.addEventListener(
    "input",
    (event) => {
      if (!event.isTrusted || !isField(event.target)) return;
      const key = fieldKey(event.target);
      if (key === null) return;
      pending.set(key, event.target.value);
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, SAVE_DELAY_MS);
    },
    true,
  );

  const saveNow = () => {
    if (timer === 0) return;
    window.clearTimeout(timer);
    flush();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveNow();
  });
  window.addEventListener("pagehide", saveNow);

  const restore = (root: Element) => {
    const fields = root.matches(FIELD_SELECTOR) ? [root] : [...root.querySelectorAll(FIELD_SELECTOR)];
    for (const field of fields) {
      if (!isField(field) || field.value !== "") continue;
      const key = fieldKey(field);
      const entry = key === null ? undefined : saved[key];
      if (entry) setNativeValue(field, entry.value);
    }
  };

  const forgetAnswered = (node: Element) => {
    const answered = node.matches(ANSWERED_SELECTOR) ? node : node.querySelector(ANSWERED_SELECTOR);
    const card = answered?.closest(CARD_SELECTOR);
    const id = card ? cardId(card) : null;
    if (id === null) return;
    const prefix = `${id}\u0000`;
    saved = readSaved();
    let changed = false;
    for (const key of Object.keys(saved)) {
      if (!key.startsWith(prefix)) continue;
      delete saved[key];
      changed = true;
    }
    if (changed) writeSaved(saved);
  };

  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.closest(CARD_SELECTOR) || node.querySelector(CARD_SELECTOR)) {
          restore(node);
          forgetAnswered(node);
        }
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  const restoreAll = () => {
    for (const card of document.querySelectorAll(CARD_SELECTOR)) restore(card);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", restoreAll, { once: true });
  else restoreAll();
  return { saveNow };
}
