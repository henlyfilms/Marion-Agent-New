import { LINUX_COMPUTER_KEYS_LIMIT, LINUX_COMPUTER_SHARE_TARGET } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import {
  browserUrl,
  linuxShellApproval,
  SHELL_OUTPUT_TAIL,
  SHELL_TIMEOUT_SECONDS,
} from "../linux-computer/computer-rules";
import { type ComputerFailed, ComputerRuntime, type ComputerRuntimeShape } from "../linux-computer/computer-runtime";
import type { DynamicToolCallParams, DynamicToolResult } from "../protocol";
import type { ToolApprovalDecision } from "./attention-registry";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "./routine-tools";
import { ToolOperationFailed } from "./tool-operation";

export const LINUX_COMPUTER_TOOL_NAMES = {
  screenshot: "computer_screenshot",
  click: "computer_click",
  type: "computer_type",
  key: "computer_key",
  scroll: "computer_scroll",
  drag: "computer_drag",
  openBrowser: "open_browser",
  shell: "computer_shell",
} as const;

export const LINUX_COMPUTER_TOOLS: ReadonlySet<string> = new Set(Object.values(LINUX_COMPUTER_TOOL_NAMES));

const COORDINATE = z.number().int().min(0).max(10_000);
const TYPE_TEXT_LIMIT = 20_000;
const COMMAND_LIMIT = 20_000;
const URL_LIMIT = 2048;

export const computerClickSchema = z.strictObject({
  x: COORDINATE,
  y: COORDINATE,
  button: z.enum(["left", "right", "middle"]).optional(),
  double: z.boolean().optional(),
});

export const computerTypeSchema = z.strictObject({ text: z.string().min(1).max(TYPE_TEXT_LIMIT) });

export const computerKeySchema = z.strictObject({
  keys: z
    .string()
    .trim()
    .min(1)
    .max(LINUX_COMPUTER_KEYS_LIMIT)
    .describe('X11 key names joined by "+", such as Return, ctrl+l, ctrl+shift+t, BackSpace, Escape, Page_Down.'),
});

export const computerScrollSchema = z.strictObject({
  x: COORDINATE,
  y: COORDINATE,
  direction: z.enum(["up", "down"]),
  amount: z.number().int().min(1).max(25).optional(),
});

export const computerDragSchema = z.strictObject({
  start_x: COORDINATE,
  start_y: COORDINATE,
  end_x: COORDINATE,
  end_y: COORDINATE,
});

export const openBrowserSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .min(1)
    .max(URL_LIMIT)
    .refine((value) => browserUrl(value) !== null, "Use an http or https address."),
});

export const computerShellSchema = z.strictObject({
  command: z.string().min(1).max(COMMAND_LIMIT),
  timeout_seconds: z
    .number()
    .int()
    .min(SHELL_TIMEOUT_SECONDS.min)
    .max(SHELL_TIMEOUT_SECONDS.max)
    .optional()
    .describe(
      `Seconds before the command stops, ${SHELL_TIMEOUT_SECONDS.min} to ${SHELL_TIMEOUT_SECONDS.max}. Default ${SHELL_TIMEOUT_SECONDS.fallback}.`,
    ),
  background: z
    .boolean()
    .optional()
    .describe("Run detached and return at once; output goes to a log file that you read later."),
});

const OWN_COMPUTER =
  "your own Linux computer (a Debian desktop in a container on the owner's Mac that only you use; the owner must turn it on for you in your agent settings)";

export const LINUX_COMPUTER_TOOL_DEFINITIONS = [
  {
    name: LINUX_COMPUTER_TOOL_NAMES.screenshot,
    description: `Take a screenshot of ${OWN_COMPUTER}. It starts the computer when it sleeps. Use it before you act on the screen.`,
    shape: {},
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.click,
    description: "Click at pixel coordinates on your Linux computer screen. Returns a new screenshot.",
    shape: computerClickSchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.type,
    description: "Type text into the focused element on your Linux computer screen. Returns a new screenshot.",
    shape: computerTypeSchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.key,
    description: "Press a key or key combination on your Linux computer. Returns a new screenshot.",
    shape: computerKeySchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.scroll,
    description: "Turn the mouse wheel at a point on your Linux computer screen. Returns a new screenshot.",
    shape: computerScrollSchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.drag,
    description:
      "Drag with the left mouse button from one point to another on your Linux computer screen. Returns a new screenshot.",
    shape: computerDragSchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.openBrowser,
    description:
      "Open an http or https address in Chromium on your Linux computer. Your browser profile on that computer stays between uses. This is not the openbot_browser. Returns a screenshot.",
    shape: openBrowserSchema.shape,
  },
  {
    name: LINUX_COMPUTER_TOOL_NAMES.shell,
    description: `Run a bash command on ${OWN_COMPUTER}, in /workspace. The output is cut to the last ${SHELL_OUTPUT_TAIL} characters. Use background: true for slow work (installs, builds, servers): it starts at once, keeps running after this turn, and the answer names the log and exit-code files to read later. Files in ${LINUX_COMPUTER_SHARE_TARGET} are in your workspace folder on the Mac. A push, deploy, send, payment or deletion needs the owner's approval each time.`,
    shape: computerShellSchema.shape,
  },
] as const;

export interface LinuxComputerToolsHost {
  runtime: ComputerRuntimeShape;
  enabled(agentId: string): boolean;
  begin(agentId: string): void;
  end(agentId: string): void;
}

export interface LinuxComputerToolContext {
  agentId: string;
  approve(reason: string): Effect.Effect<ToolApprovalDecision, ToolOperationFailed>;
  redact(text: string): string;
}

function screenshotResult(caption: string, jpeg: Uint8Array, width: number, height: number): DynamicToolResult {
  return {
    success: true,
    contentItems: [
      { type: "inputText", text: `${caption} The screen is ${width}x${height} px.` },
      { type: "inputImage", imageUrl: `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}` },
    ],
  };
}

function invalid(tool: string, error: z.ZodError): OpenBotToolResponse {
  return openBotToolFailure(
    `The ${tool} request is not valid: ${error.issues.map((issue) => issue.message).join("; ")}`,
  );
}

const withScreenshot = (
  agentId: string,
  caption: string,
  action: Effect.Effect<void, ComputerFailed, ComputerRuntime>,
) =>
  Effect.gen(function* () {
    const runtime = yield* ComputerRuntime;
    yield* action;
    const shot = yield* runtime.screenshot(agentId);
    return screenshotResult(caption, shot.jpeg, shot.width, shot.height);
  });

const runTool = (params: DynamicToolCallParams, context: LinuxComputerToolContext) =>
  Effect.gen(function* () {
    const runtime = yield* ComputerRuntime;
    const { agentId } = context;
    const args = params.arguments ?? {};
    switch (params.tool) {
      case LINUX_COMPUTER_TOOL_NAMES.screenshot:
        return yield* withScreenshot(agentId, "Current screen.", Effect.void);
      case LINUX_COMPUTER_TOOL_NAMES.click: {
        const parsed = computerClickSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        const input = {
          x: parsed.data.x,
          y: parsed.data.y,
          button: parsed.data.button ?? "left",
          double: parsed.data.double === true,
        };
        return yield* withScreenshot(agentId, `Clicked (${input.x}, ${input.y}).`, runtime.click(agentId, input));
      }
      case LINUX_COMPUTER_TOOL_NAMES.type: {
        const parsed = computerTypeSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        return yield* withScreenshot(
          agentId,
          `Typed ${parsed.data.text.length} characters.`,
          runtime.type(agentId, parsed.data.text),
        );
      }
      case LINUX_COMPUTER_TOOL_NAMES.key: {
        const parsed = computerKeySchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        return yield* withScreenshot(agentId, `Pressed ${parsed.data.keys}.`, runtime.key(agentId, parsed.data.keys));
      }
      case LINUX_COMPUTER_TOOL_NAMES.scroll: {
        const parsed = computerScrollSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        const input = { ...parsed.data, amount: parsed.data.amount ?? 3 };
        return yield* withScreenshot(agentId, `Scrolled ${input.direction}.`, runtime.scroll(agentId, input));
      }
      case LINUX_COMPUTER_TOOL_NAMES.drag: {
        const parsed = computerDragSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        const input = {
          startX: parsed.data.start_x,
          startY: parsed.data.start_y,
          endX: parsed.data.end_x,
          endY: parsed.data.end_y,
        };
        return yield* withScreenshot(agentId, "Dragged.", runtime.drag(agentId, input));
      }
      case LINUX_COMPUTER_TOOL_NAMES.openBrowser: {
        const parsed = openBrowserSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        return yield* withScreenshot(
          agentId,
          `Opened ${parsed.data.url}.`,
          runtime.openBrowser(agentId, parsed.data.url),
        );
      }
      default: {
        const parsed = computerShellSchema.safeParse(args);
        if (!parsed.success) return invalid(params.tool, parsed.error);
        const { command } = parsed.data;
        const reason = linuxShellApproval(command);
        if (reason !== null) {
          const answer = yield* context.approve(
            sourceText("status.computerUse.linuxShellApproval", { command: context.redact(command.slice(0, 400)) }),
          );
          if (answer !== "accept") return openBotToolFailure(sourceText("error.computerUse.linuxShellDeclined"));
        }
        const result = yield* runtime.shell(agentId, {
          command,
          timeoutSeconds: parsed.data.timeout_seconds ?? SHELL_TIMEOUT_SECONDS.fallback,
          background: parsed.data.background === true,
        });
        if (result.kind === "background")
          return openBotToolResult({
            background: true,
            job: result.job,
            pid: result.pid,
            log: result.log,
            exit_file: result.exitFile,
            note: `Runs in the background on your Linux computer. Read it with: tail -n 50 ${result.log}. The exit code is in ${result.exitFile} when it ends.`,
          });
        return openBotToolResult({
          exit_code: result.exitCode,
          ...(result.timedOut ? { timed_out: true } : {}),
          output: context.redact(result.output),
        });
      }
    }
  });

export const handleLinuxComputerTool = Effect.fn("LinuxComputerTools.handle")(
  function* (
    params: DynamicToolCallParams,
    host: LinuxComputerToolsHost | null,
    context: LinuxComputerToolContext,
  ): Effect.fn.Return<DynamicToolResult, ToolOperationFailed> {
    if (!host) return openBotToolFailure(sourceText("error.computerUse.linuxUnavailable"));
    if (!host.enabled(context.agentId)) return openBotToolFailure(sourceText("error.computerUse.linuxOff"));
    host.begin(context.agentId);
    const result = yield* runTool(params, context).pipe(
      Effect.provideService(ComputerRuntime, host.runtime),
      Effect.catchTag("ComputerFailed", (failure) =>
        Effect.succeed(openBotToolFailure(context.redact(failure.message))),
      ),
      Effect.ensuring(Effect.sync(() => host.end(context.agentId))),
    );
    return result;
  },
  Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
);
