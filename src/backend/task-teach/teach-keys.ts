export type TeachKeyAction = "step" | "typing" | "ignore" | "gap-typing" | "gap-key";

const MODIFIERS = ["Control", "Alt", "Meta", "Shift"] as const;
const MODIFIER_KEYS = new Set([...MODIFIERS, "CapsLock", "Fn", "OS", "AltGraph"]);
const NAMED_KEYS = new Set([
  "Enter",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Delete",
  "Backspace",
  "Space",
  ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`),
]);
const FIELD_KEYS = new Set(["Enter", "Tab", "Escape", ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`)]);
const FIELD_SHORTCUTS = new Set(["a", "c", "v", "x", "z", "y"]);

export function teachKeyName(
  key: string,
  modifiers: { control?: boolean; alt?: boolean; meta?: boolean; shift?: boolean },
): string {
  const base = key === " " ? "Space" : key.length === 1 ? key.toLowerCase() : key;
  const printable = key.length === 1;
  const parts = [
    ...(modifiers.control ? ["Control"] : []),
    ...(modifiers.alt ? ["Alt"] : []),
    ...(modifiers.meta ? ["Meta"] : []),
    ...(modifiers.shift && (!printable || modifiers.control || modifiers.alt || modifiers.meta) ? ["Shift"] : []),
  ];
  return [...parts, printable && parts.length === 0 ? key : base].join("+");
}

function split(key: string): { modifiers: string[]; base: string } {
  const parts = key.length > 1 ? key.split("+") : [key];
  const base = parts.pop() ?? "";
  return { modifiers: parts, base: base === "" && key.endsWith("+") ? "+" : base };
}

function typesText(modifiers: readonly string[]): boolean {
  if (modifiers.includes("Meta")) return false;
  if (modifiers.includes("Control")) return modifiers.includes("Alt");
  return true;
}

export function teachKeyAction(key: string, inField: boolean): TeachKeyAction {
  const { modifiers, base } = split(key);
  if (!base || MODIFIER_KEYS.has(base)) return "ignore";
  const named = NAMED_KEYS.has(base);
  const printable = [...base].length === 1;
  if (!named && !printable) return "gap-key";
  if (!named && typesText(modifiers)) return inField ? "typing" : "gap-typing";
  if (inField) {
    if (named) return FIELD_KEYS.has(base) ? "step" : "typing";
    return FIELD_SHORTCUTS.has(base.toLowerCase()) ? "typing" : "step";
  }
  return "step";
}
