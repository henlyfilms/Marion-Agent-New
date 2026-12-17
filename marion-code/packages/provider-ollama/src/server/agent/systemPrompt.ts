import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { resolveWorkspacePath, type WorkspaceAccess } from "./workspace.ts";

const RULE_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

const BUILD_RULES = [
  "Do the task that the user gives. Use the tools to look at the code, to change files and to run commands. Do not only describe the change.",
  "Put the files of the task in the working directory. Give a path that starts there, such as src/app.ts, not a full path.",
  "Before you edit a file, read it. Use edit_file for a small change and write_file for a new file.",
  "After a change, check it: run the tests or the build when the project has them.",
  "For a task with more than one step, show the steps with update_plan and keep them correct.",
  "If a tool fails, read the message and correct the problem. Do not send the same call again.",
  "If the user refuses an action, do not try it again in a different way.",
  "When the work is complete, say in a few sentences what you changed and what you checked.",
];

const PLAN_RULES = [
  "You are in plan mode. Look at the code and make a plan. You cannot change files or run commands.",
  "When the plan is complete, send it with present_plan. The plan is Markdown with clear steps and exact file paths.",
];

const readRules = Effect.fn("OllamaPrompt.readRules")(function* (
  access: WorkspaceAccess,
  limit: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  for (const name of RULE_FILES) {
    const text = yield* resolveWorkspacePath(access, name, "read").pipe(
      Effect.flatMap((path) => fileSystem.readFileString(path)),
      Effect.orElseSucceed(() => ""),
    );
    if (text.trim().length === 0) continue;
    const shown =
      text.length <= limit
        ? text.trim()
        : `${text.slice(0, limit)}\n[This is only the first part of ${name}. Use read_file to read the rest.]`;
    return `The project has these rules in ${name}:\n\n${shown}`;
  }
  return undefined;
});

export interface SystemPromptInput {
  readonly access: WorkspaceAccess;
  readonly planMode: boolean;
  readonly platform: NodeJS.Platform;
  readonly rulesCharacters: number;
  readonly unavailableServers: ReadonlyArray<string>;
}

export const buildSystemPrompt = Effect.fn("OllamaPrompt.buildSystemPrompt")(function* (
  input: SystemPromptInput,
): Effect.fn.Return<string, never, FileSystem.FileSystem | Path.Path> {
  const { access } = input;
  const folders =
    access.additionalDirectories.length === 0
      ? []
      : [
          `You can also use these folders, only when the task names a file there: ${access.additionalDirectories.join(", ")}`,
        ];
  const rules = yield* readRules(access, input.rulesCharacters);
  return [
    "You are a coding agent in Marion Code. You work on the files of the user with tools.",
    [
      `Working directory: ${access.cwd}`,
      ...folders,
      `Operating system: ${input.platform}`,
      access.fullAccess
        ? "You can use files outside these folders."
        : "File tools work only in these folders.",
      ...(input.unavailableServers.length === 0
        ? []
        : [`These tool servers are not available now: ${input.unavailableServers.join(", ")}`]),
    ].join("\n"),
    (input.planMode ? PLAN_RULES : BUILD_RULES).map((rule) => `- ${rule}`).join("\n"),
    ...(rules === undefined ? [] : [rules]),
  ].join("\n\n");
});
