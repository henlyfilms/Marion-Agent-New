import type { Puzzle } from "@marion/ui";

type ComposerCommandGroup = "chat" | "agent" | "tools";

export interface ComposerCommandChoice {
  id: string;
  label: string;
  current?: boolean | undefined;
}

export interface ComposerCommand {
  name: string;
  aliases?: readonly string[] | undefined;
  title: string;
  description: string;
  icon: typeof Puzzle;
  group: ComposerCommandGroup;
  argumentHint?: string | undefined;
  multiline?: true | undefined;
  choices?: readonly ComposerCommandChoice[] | undefined;
  sendsText?: boolean | undefined;
  run: (argument: string) => void | Promise<void>;
}

export interface SlashQuery {
  name: string;
  argument: string;
  hasArgument: boolean;
}

const SLASH_QUERY = /^\s*\/([^\s/\n￼]*)(?:([ \t]+)([^\n￼]*))?$/u;

export function slashQueryAt(beforeCaret: string): SlashQuery | null {
  const match = SLASH_QUERY.exec(beforeCaret);
  if (!match) return null;
  return {
    name: (match[1] ?? "").toLocaleLowerCase(),
    argument: (match[3] ?? "").trim(),
    hasArgument: match[2] !== undefined,
  };
}

export function commandTakesArgument(command: ComposerCommand): boolean {
  return Boolean(command.choices?.length) || command.argumentHint !== undefined || command.sendsText === true;
}

function commandNames(command: ComposerCommand): string[] {
  return [command.name, ...(command.aliases ?? [])].map((name) => name.toLocaleLowerCase());
}

function commandMatchRank(command: ComposerCommand, query: string): number | null {
  if (!query) return 0;
  const names = commandNames(command);
  if (names.includes(query)) return 0;
  if (command.name.toLocaleLowerCase().startsWith(query)) return 1;
  if (names.some((name) => name.startsWith(query))) return 2;
  if (names.some((name) => name.includes(query))) return 3;
  const title = command.title.toLocaleLowerCase();
  if (title.split(/[\s\-_]+/u).some((word) => word.startsWith(query))) return 4;
  return command.description.toLocaleLowerCase().includes(query) ? 5 : null;
}

export function matchingCommands(commands: readonly ComposerCommand[], query: string): ComposerCommand[] {
  const ranked = commands.flatMap((command, index) => {
    const rank = commandMatchRank(command, query);
    return rank === null ? [] : [{ command, rank, index }];
  });
  ranked.sort((left, right) => left.rank - right.rank || left.index - right.index);
  return ranked.map(({ command }) => command);
}

export function exactCommand(commands: readonly ComposerCommand[], name: string): ComposerCommand | undefined {
  const query = name.toLocaleLowerCase();
  return commands.find((command) => commandNames(command).includes(query));
}

export function matchingChoices(command: ComposerCommand, argument: string): ComposerCommandChoice[] {
  const choices = command.choices ?? [];
  const query = argument.trim().toLocaleLowerCase();
  if (!query) return [...choices];
  const starts = choices.filter(
    (choice) => choice.id.toLocaleLowerCase().startsWith(query) || choice.label.toLocaleLowerCase().startsWith(query),
  );
  if (starts.length > 0) return starts;
  return choices.filter(
    (choice) => choice.id.toLocaleLowerCase().includes(query) || choice.label.toLocaleLowerCase().includes(query),
  );
}

const MULTILINE_COMMAND = /^\s*\/([^\s/]+)\s+(\S[\s\S]*)$/u;

function multilineCommand(
  commands: readonly ComposerCommand[],
  text: string,
): { command: ComposerCommand; argument: string } | null {
  const [, name, argument] = MULTILINE_COMMAND.exec(text) ?? [];
  if (!name || !argument) return null;
  const command = exactCommand(commands, name);
  return command?.multiline ? { command, argument: argument.trim() } : null;
}

export function commandForSubmit(
  commands: readonly ComposerCommand[],
  text: string,
): { command: ComposerCommand; argument: string } | null {
  const query = slashQueryAt(text);
  if (!query) return multilineCommand(commands, text);
  if (!query.name) return null;
  const command = exactCommand(commands, query.name);
  if (!command || command.sendsText) return null;
  if (query.argument && !commandTakesArgument(command)) return null;
  if (command.choices && query.argument) {
    const choice = matchingChoices(command, query.argument)[0];
    return { command, argument: choice ? choice.id : query.argument };
  }
  return { command, argument: query.argument };
}
