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
const FIELD_KEYS = new Set(["Enter", "Tab", "Escape"]);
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

export function teachKeyAction(key: string, inField: boolean): TeachKeyAction {
  const { modifiers, base } = split(key);
  if (!base || MODIFIER_KEYS.has(base)) return "ignore";
  const command = modifiers.some((modifier) => modifier !== "Shift");
  const named = NAMED_KEYS.has(base);
  const printable = [...base].length === 1;
  if (!named && !printable) return "gap-key";
  if (inField) {
    if (!command && (!named || !FIELD_KEYS.has(base))) return "typing";
    if (command && printable && FIELD_SHORTCUTS.has(base.toLowerCase())) return "typing";
    return "step";
  }
  if (!command && printable) return "gap-typing";
  return "step";
}
