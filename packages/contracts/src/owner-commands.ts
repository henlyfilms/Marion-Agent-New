export const OWNER_COMMANDS = ["council", "second", "plan", "recap", "check"] as const;
export type OwnerCommandName = (typeof OWNER_COMMANDS)[number];

export const OWNER_COMMAND_ALIASES = {
  council: ["debate", "consensus"],
  second: ["opinion"],
  plan: [],
  recap: ["status"],
  check: ["verify"],
} as const satisfies Record<OwnerCommandName, readonly string[]>;

export interface OwnerCommand {
  name: OwnerCommandName;
  request: string;
}

const COMMAND_TEXT = /^\s*\/([a-z]+)(?=\s|$)([\s\S]*)$/iu;

export function ownerCommandOf(text: string): OwnerCommand | null {
  const match = COMMAND_TEXT.exec(text);
  const typed = match?.[1]?.toLowerCase();
  if (!typed) return null;
  const name = OWNER_COMMANDS.find((command) => {
    const names: readonly string[] = [command, ...OWNER_COMMAND_ALIASES[command]];
    return names.includes(typed);
  });
  return name ? { name, request: (match?.[2] ?? "").trim() } : null;
}
