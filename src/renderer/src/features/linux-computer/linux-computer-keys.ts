import type { LinuxComputerControl } from "@openbot/contracts/ipc";

const SPECIAL_KEYS: Readonly<Record<string, string>> = {
  Enter: "Return",
  Backspace: "BackSpace",
  Tab: "Tab",
  Escape: "Escape",
  Delete: "Delete",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "Page_Up",
  PageDown: "Page_Down",
};

export interface PressedKey {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export function controlForKey(pressed: PressedKey): LinuxComputerControl | null {
  const modifiers = [...(pressed.ctrlKey || pressed.metaKey ? ["ctrl"] : []), ...(pressed.altKey ? ["alt"] : [])];
  const special = SPECIAL_KEYS[pressed.key];
  if (special) return { kind: "key", keys: [...modifiers, ...(pressed.shiftKey ? ["shift"] : []), special].join("+") };
  if (Array.from(pressed.key).length !== 1) return null;
  if (modifiers.length === 0) return { kind: "type", text: pressed.key };
  if (!/^[A-Za-z0-9]$/u.test(pressed.key)) return null;
  return {
    kind: "key",
    keys: [...modifiers, ...(pressed.shiftKey ? ["shift"] : []), pressed.key.toLowerCase()].join("+"),
  };
}

export function screenPoint(
  pointer: { clientX: number; clientY: number },
  rect: { left: number; top: number; width: number; height: number },
  screen: { width: number; height: number },
): { x: number; y: number } | null {
  if (rect.width <= 0 || rect.height <= 0) return null;
  const x = Math.round(((pointer.clientX - rect.left) * screen.width) / rect.width);
  const y = Math.round(((pointer.clientY - rect.top) * screen.height) / rect.height);
  if (x < 0 || y < 0 || x >= screen.width || y >= screen.height) return null;
  return { x, y };
}
