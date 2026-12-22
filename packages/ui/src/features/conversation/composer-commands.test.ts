import { Puzzle } from "@marion/ui";
import { describe, expect, it } from "vitest";
import {
  type ComposerCommand,
  commandForSubmit,
  exactCommand,
  matchingChoices,
  matchingCommands,
  slashQueryAt,
} from "./composer-commands";

function command(name: string, extra: Partial<ComposerCommand> = {}): ComposerCommand {
  return {
    name,
    title: name,
    description: `${name} description`,
    icon: Puzzle,
    group: "chat",
    run: () => undefined,
    ...extra,
  };
}

const clear = command("clear", { aliases: ["new", "reset"], title: "Clear chat" });
const compact = command("compact", { aliases: ["summarize"] });
const search = command("search", { argumentHint: "words" });
const effort = command("effort", {
  aliases: ["think"],
  choices: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", current: true },
    { id: "high", label: "High" },
  ],
});
const commands = [clear, compact, search, effort];

describe("slashQueryAt", () => {
  it("reads a name and an argument", () => {
    expect(slashQueryAt("/Effort  high ")).toEqual({ name: "effort", argument: "high", hasArgument: true });
    expect(slashQueryAt("/cl")).toEqual({ name: "cl", argument: "", hasArgument: false });
    expect(slashQueryAt("/")).toEqual({ name: "", argument: "", hasArgument: false });
  });

  it("ignores paths and text that does not start with a slash", () => {
    expect(slashQueryAt("/usr/bin")).toBeNull();
    expect(slashQueryAt("see /clear")).toBeNull();
    expect(slashQueryAt("/clear\nmore")).toBeNull();
  });
});

describe("matchingCommands", () => {
  it("puts exact names and aliases first", () => {
    expect(
      matchingCommands(commands, "c")
        .slice(0, 2)
        .map((item) => item.name),
    ).toEqual(["clear", "compact"]);
    expect(matchingCommands(commands, "reset")[0]).toBe(clear);
    expect(matchingCommands(commands, "think")[0]).toBe(effort);
  });

  it("returns every command for an empty query and none for a miss", () => {
    expect(matchingCommands(commands, "")).toHaveLength(commands.length);
    expect(matchingCommands(commands, "zzzz")).toEqual([]);
  });

  it("finds commands by a word of the title", () => {
    expect(matchingCommands(commands, "chat")[0]).toBe(clear);
  });
});

describe("exactCommand and matchingChoices", () => {
  it("finds a command by an alias", () => {
    expect(exactCommand(commands, "NEW")).toBe(clear);
    expect(exactCommand(commands, "cle")).toBeUndefined();
  });

  it("filters choices by id or label", () => {
    expect(matchingChoices(effort, "").map((choice) => choice.id)).toEqual(["low", "medium", "high"]);
    expect(matchingChoices(effort, "hi").map((choice) => choice.id)).toEqual(["high"]);
    expect(matchingChoices(effort, "ed").map((choice) => choice.id)).toEqual(["medium"]);
  });
});

describe("commandForSubmit", () => {
  it("runs a typed command", () => {
    expect(commandForSubmit(commands, "/clear")).toEqual({ command: clear, argument: "" });
    expect(commandForSubmit(commands, " /reset ")).toEqual({ command: clear, argument: "" });
  });

  it("passes the argument and completes a choice", () => {
    expect(commandForSubmit(commands, "/search launch plan")).toEqual({ command: search, argument: "launch plan" });
    expect(commandForSubmit(commands, "/effort hi")).toEqual({ command: effort, argument: "high" });
    expect(commandForSubmit(commands, "/effort max")).toEqual({ command: effort, argument: "max" });
  });

  it("sends text as a message when a command takes no argument", () => {
    expect(commandForSubmit(commands, "/clear the cache please")).toBeNull();
    expect(commandForSubmit(commands, "/new idea for the launch")).toBeNull();
  });

  it("keeps the lines of a command that takes a longer text", () => {
    const btw = command("btw", { aliases: ["side"], argumentHint: "question", multiline: true });
    expect(commandForSubmit([...commands, btw], "/side First line\nsecond line ")).toEqual({
      command: btw,
      argument: "First line\nsecond line",
    });
    expect(commandForSubmit([...commands, btw], "/search first\nsecond")).toBeNull();
    expect(commandForSubmit([...commands, btw], "Hello\n/btw second")).toBeNull();
  });

  it("does not run unknown commands or plain text", () => {
    expect(commandForSubmit(commands, "/zzzz")).toBeNull();
    expect(commandForSubmit(commands, "hello")).toBeNull();
    expect(commandForSubmit(commands, "/")).toBeNull();
  });
});
