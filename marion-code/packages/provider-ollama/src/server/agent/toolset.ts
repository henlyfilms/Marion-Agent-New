import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { runShellCommand } from "./commandRunner.ts";
import {
  prepareEditFile,
  prepareListFiles,
  prepareReadFile,
  prepareSearchText,
  prepareWriteFile,
  type FileToolEnv,
} from "./fileTools.ts";
import type { OllamaToolCall, OllamaToolDefinition } from "./ollamaChat.ts";
import { ToolArgumentsError, ToolFailure, type PreparedTool } from "./toolTypes.ts";
import { resolveWorkspacePath, type WorkspaceAccess } from "./workspace.ts";

const DEFAULT_COMMAND_SECONDS = 120;
const LONGEST_COMMAND_SECONDS = 3_600;

const LenientNumber = Schema.Union([Schema.Number, Schema.NumberFromString]);
const LenientBoolean = Schema.Union([Schema.Boolean, Schema.String]);
const optionalNumber = Schema.optional(Schema.NullOr(LenientNumber));
const optionalBoolean = Schema.optional(Schema.NullOr(LenientBoolean));
const optionalString = Schema.optional(Schema.NullOr(Schema.String));

const ReadFileArguments = Schema.Struct({
  path: Schema.String,
  offset: optionalNumber,
  limit: optionalNumber,
});
const WriteFileArguments = Schema.Struct({ path: Schema.String, content: Schema.String });
const EditFileArguments = Schema.Struct({
  path: Schema.String,
  old_text: Schema.String,
  new_text: Schema.String,
  replace_all: optionalBoolean,
});
const ListFilesArguments = Schema.Struct({ path: optionalString, pattern: optionalString });
const SearchTextArguments = Schema.Struct({
  pattern: Schema.String,
  path: optionalString,
  include: optionalString,
  ignore_case: optionalBoolean,
});
const RunCommandArguments = Schema.Struct({
  command: Schema.String,
  cwd: optionalString,
  timeout_seconds: optionalNumber,
});
const PlanStepStatus = Schema.Literals(["pending", "in_progress", "completed"]);
const UpdatePlanArguments = Schema.Struct({
  steps: Schema.Array(Schema.Struct({ step: Schema.String, status: PlanStepStatus })),
});
const PresentPlanArguments = Schema.Struct({ plan: Schema.String });

export type PlanSteps = typeof UpdatePlanArguments.Type.steps;

const definition = (
  name: string,
  description: string,
  properties: Readonly<Record<string, unknown>>,
  required: ReadonlyArray<string>,
): OllamaToolDefinition => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

const text = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });
const boolean = (description: string) => ({ type: "boolean", description });

const READ_TOOLS: ReadonlyArray<OllamaToolDefinition> = [
  definition(
    "read_file",
    "Read a text file. Long files come in parts.",
    {
      path: text("The file path."),
      offset: integer("The first line to read. The first line is 1."),
      limit: integer("The number of lines to read."),
    },
    ["path"],
  ),
  definition(
    "list_files",
    "List the files in a folder and its subfolders. Folders such as node_modules and .git are left out.",
    {
      path: text("The folder. The default is the working directory."),
      pattern: text("A glob pattern, for example src/**/*.ts or *.json."),
    },
    [],
  ),
  definition(
    "search_text",
    "Search for a regular expression in files. The result shows file:line:text.",
    {
      pattern: text("A simple regular expression with no look-around."),
      path: text("The folder or file to search. The default is the working directory."),
      include: text("A glob pattern that limits the files, for example *.ts."),
      ignore_case: boolean("Set to true to ignore upper and lower case."),
    },
    ["pattern"],
  ),
];

const CHANGE_TOOLS: ReadonlyArray<OllamaToolDefinition> = [
  definition(
    "edit_file",
    "Replace exact text in a file. Read the file first and copy old_text exactly.",
    {
      path: text("The file path."),
      old_text: text("The exact text to replace. It must be in the file one time."),
      new_text: text("The text to put in its place."),
      replace_all: boolean("Set to true to replace every match."),
    },
    ["path", "old_text", "new_text"],
  ),
  definition(
    "write_file",
    "Create a file or replace all of its content.",
    { path: text("The file path."), content: text("The complete content of the file.") },
    ["path", "content"],
  ),
  definition(
    "run_command",
    "Run a shell command and get its output and exit code.",
    {
      command: text("The shell command."),
      cwd: text("The folder to run it in. The default is the working directory."),
      timeout_seconds: integer(
        `Stop the command after this time. The default is ${DEFAULT_COMMAND_SECONDS}, the maximum is ${LONGEST_COMMAND_SECONDS}.`,
      ),
    },
    ["command"],
  ),
];

const UPDATE_PLAN_TOOL = definition(
  "update_plan",
  "Show the user the list of steps for a task with more than one step. Send the complete list each time.",
  {
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          step: text("The step in a few words."),
          status: { type: "string", enum: ["pending", "in_progress", "completed"] },
        },
        required: ["step", "status"],
      },
    },
  },
  ["steps"],
);

const PRESENT_PLAN_TOOL = definition(
  "present_plan",
  "Show the user the finished plan. Use it one time, when the plan is complete.",
  { plan: text("The complete plan in Markdown.") },
  ["plan"],
);

export const builtInTools = (planMode: boolean): ReadonlyArray<OllamaToolDefinition> =>
  planMode
    ? [...READ_TOOLS, PRESENT_PLAN_TOOL]
    : [...READ_TOOLS, ...CHANGE_TOOLS, UPDATE_PLAN_TOOL];

export interface ToolContext {
  readonly access: WorkspaceAccess;
  readonly planMode: boolean;
  readonly outputCharacters: number;
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly showSteps: (steps: PlanSteps) => Effect.Effect<void>;
  readonly showPlan: (markdown: string) => Effect.Effect<void>;
}

export type BuiltInToolEnv = FileToolEnv | ChildProcessSpawner.ChildProcessSpawner;

const isOn = (value: boolean | string | null | undefined): boolean =>
  value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");

const decodeJsonText = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const decodeArguments = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  call: OllamaToolCall,
) => {
  const raw = call.function.arguments;
  const input = typeof raw === "string" ? decodeJsonText(raw) : Effect.succeed(raw);
  return input.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(
      (error) =>
        new ToolArgumentsError({
          detail: `The arguments of ${call.function.name} are not valid. ${error.message}`,
        }),
    ),
  );
};

const prepareCommand = Effect.fn("OllamaTools.prepareCommand")(function* (
  context: ToolContext,
  input: typeof RunCommandArguments.Type,
): Effect.fn.Return<PreparedTool<BuiltInToolEnv>, ToolFailure, BuiltInToolEnv> {
  const command = input.command.trim();
  if (command.length === 0) return yield* new ToolFailure({ detail: "The command is empty." });
  const cwd = yield* resolveWorkspacePath(context.access, input.cwd?.trim() || ".", "read").pipe(
    Effect.mapError((error) => new ToolFailure({ detail: error.message })),
  );
  const seconds = Math.min(
    LONGEST_COMMAND_SECONDS,
    Math.max(1, input.timeout_seconds ?? DEFAULT_COMMAND_SECONDS),
  );
  return {
    view: { title: command, kind: "execute", rawInput: { command, cwd } },
    asksPermission: true,
    run: Effect.fn("OllamaTools.runCommand")(function* (report) {
      const outcome = yield* runShellCommand({
        command,
        cwd,
        environment: context.environment,
        platform: context.platform,
        timeoutMs: seconds * 1_000,
        outputCharacters: context.outputCharacters,
        onProgress: (output) => report({ stdout: output }),
      });
      const note = outcome.timedOut
        ? `[The command did not finish in ${seconds} seconds and was stopped.]`
        : outcome.exitCode === undefined
          ? "[The command was stopped by a signal.]"
          : `[Exit code ${outcome.exitCode}]`;
      const output = outcome.output.trimEnd();
      const shown = outcome.exitCode === undefined ? `${output}\n${note}`.trim() : output;
      return {
        text: `${output}\n${note}`.trim(),
        failed: outcome.exitCode !== 0,
        rawOutput: {
          stdout: shown,
          ...(outcome.exitCode === undefined ? {} : { exitCode: outcome.exitCode }),
        },
      };
    }),
  };
});

export const isBuiltInTool = (name: string, planMode: boolean): boolean =>
  builtInTools(planMode).some((tool) => tool.function.name === name);

export const prepareBuiltInTool = Effect.fn("OllamaTools.prepareBuiltInTool")(function* (
  context: ToolContext,
  call: OllamaToolCall,
): Effect.fn.Return<
  PreparedTool<BuiltInToolEnv>,
  ToolArgumentsError | ToolFailure,
  BuiltInToolEnv
> {
  switch (call.function.name) {
    case "read_file": {
      const input = yield* decodeArguments(ReadFileArguments, call);
      return yield* prepareReadFile(
        context.access,
        {
          path: input.path,
          offset: input.offset ?? undefined,
          limit: input.limit ?? undefined,
        },
        context.outputCharacters,
      );
    }
    case "list_files": {
      const input = yield* decodeArguments(ListFilesArguments, call);
      return yield* prepareListFiles(context.access, {
        path: input.path ?? undefined,
        pattern: input.pattern ?? undefined,
      });
    }
    case "search_text": {
      const input = yield* decodeArguments(SearchTextArguments, call);
      return yield* prepareSearchText(
        context.access,
        {
          pattern: input.pattern,
          path: input.path ?? undefined,
          include: input.include ?? undefined,
          ignoreCase: isOn(input.ignore_case),
        },
        { environment: context.environment, platform: context.platform },
      );
    }
    case "write_file":
      return yield* prepareWriteFile(
        context.access,
        yield* decodeArguments(WriteFileArguments, call),
      );
    case "edit_file": {
      const input = yield* decodeArguments(EditFileArguments, call);
      return yield* prepareEditFile(context.access, {
        path: input.path,
        oldText: input.old_text,
        newText: input.new_text,
        replaceAll: isOn(input.replace_all),
      });
    }
    case "run_command":
      return yield* prepareCommand(context, yield* decodeArguments(RunCommandArguments, call));
    case "update_plan": {
      const { steps } = yield* decodeArguments(UpdatePlanArguments, call);
      return {
        view: { title: "Update the plan", kind: "think", rawInput: {} },
        asksPermission: false,
        run: () =>
          context
            .showSteps(steps)
            .pipe(Effect.as({ text: "The user sees the new steps.", failed: false })),
      };
    }
    case "present_plan": {
      const { plan } = yield* decodeArguments(PresentPlanArguments, call);
      if (plan.trim().length === 0) {
        return yield* new ToolArgumentsError({ detail: "The plan is empty." });
      }
      return {
        view: { title: "Show the plan", kind: "think", rawInput: {} },
        asksPermission: false,
        run: () =>
          context
            .showPlan(plan)
            .pipe(Effect.as({ text: "The user sees the plan.", failed: false })),
      };
    }
    default:
      return yield* new ToolArgumentsError({
        detail: `There is no tool with the name ${call.function.name}.`,
      });
  }
});
