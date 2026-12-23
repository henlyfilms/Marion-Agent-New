import {
  CommandId,
  type MacStepAnswerInput,
  MacStepRequestError,
  type OrchestrationV2MacStepStatus,
  OrchestratorMcpFailure,
  type OrchestratorMcpMacStepInput,
  type OrchestratorMcpMacStepResult,
  TurnItemId,
} from "@marion-code/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { openMacStep } from "../orchestration-v2/macStepRequest.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

/** The steps that agents here ask to run on the owner's Mac. This computer can only ask. */
export class MacSteps extends Context.Service<
  MacSteps,
  {
    /** Shows a card in the calling chat and returns at once. */
    readonly request: (
      scope: McpInvocationContext.McpInvocationScope,
      input: OrchestratorMcpMacStepInput,
    ) => Effect.Effect<OrchestratorMcpMacStepResult, OrchestratorMcpFailure>;
    /** Takes the owner's answer once and tells the agent. */
    readonly answer: (input: MacStepAnswerInput) => Effect.Effect<void, MacStepRequestError>;
  }
>()("marion-code/servers/MacSteps") {}

const STATUS_MESSAGES: Record<OrchestrationV2MacStepStatus, string> = {
  waiting:
    "Asked. The answer comes as a message in this chat. If the Mac is closed, it waits. Do not wait, poll or ask again.",
  ran: "The step already ran. Its result came as a message.",
  declined: "The user did not allow this step.",
  cancelled: "The request was closed without an answer.",
};
const resultOf = (status: OrchestrationV2MacStepStatus): OrchestratorMcpMacStepResult => ({
  status,
  message: STATUS_MESSAGES[status],
});

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const random = yield* SecureRandom.SecureRandom;

  const unavailable = (cause: unknown) =>
    new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Could not ask for the step: ${cause instanceof Error ? cause.message : String(cause)}`,
    });

  const request: MacSteps["Service"]["request"] = Effect.fn("MacSteps.request")(
    function* (scope, input) {
      const caller = scope.thread;
      if (scope.macSteps !== true || caller === undefined || caller.subagent === true) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "No Mac is available for this chat. Go on without it and say what is left.",
        });
      }
      const { threadId } = caller;
      const key = input.clientRequestId ?? (yield* random.uuidV4());
      const turnItemId = TurnItemId.make(
        `turn-item:mac-step:${[threadId, scope.requestNamespace, key].map(encodeURIComponent).join(":")}`,
      );
      const records = yield* threads
        .getThreadRecords(threadId, ["runs", "turnItems"], {
          turnItemTypes: ["mac_step"],
          messageRoles: [],
        })
        .pipe(Effect.mapError(unavailable));
      const known = records.turnItems.find((item) => item.id === turnItemId);
      if (known?.type === "mac_step") return resultOf(known.stepStatus);
      const run = ThreadManagementService.latestActiveRun(records);
      if (
        run === undefined ||
        run.rootNodeId === null ||
        run.providerInstanceId !== caller.providerInstanceId
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "Asking for a step on the Mac requires an active run of this chat.",
        });
      }
      yield* threads
        .dispatch({
          type: "mac_step.request",
          commandId: CommandId.make(`${turnItemId}:request`),
          threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          turnItemId,
          environmentId: yield* environment.getEnvironmentId,
          command: input.command,
          folder: input.folder ?? null,
          reason: input.reason,
        })
        .pipe(Effect.mapError(unavailable));
      return resultOf("waiting");
    },
  );

  const answer: MacSteps["Service"]["answer"] = Effect.fn("MacSteps.answer")(function* (input) {
    const { threadId, turnItemId } = input;
    const environmentId = yield* environment.getEnvironmentId;
    const open = yield* Effect.gen(function* () {
      if ((yield* threads.getThreadShell(threadId)) === null) return undefined;
      const records = yield* threads.getThreadRecords(threadId, ["runs", "turnItems"], {
        turnItemTypes: ["mac_step"],
        messageRoles: [],
      });
      return openMacStep(records, turnItemId, environmentId);
    }).pipe(Effect.mapError((cause) => new MacStepRequestError({ reason: "failed", cause })));
    if (open === undefined) return yield* new MacStepRequestError({ reason: "closed" });
    if (input.answer.type === "confirm") return;
    const attempt = yield* random.uuidV4();
    yield* threads
      .dispatch({
        type: "mac_step.answer",
        commandId: CommandId.make(`${turnItemId}:answer:${attempt}`),
        threadId,
        turnItemId,
        environmentId,
        answer: input.answer,
      })
      .pipe(Effect.mapError((cause) => new MacStepRequestError({ reason: "failed", cause })));
  });

  return MacSteps.of({ request, answer });
});

export const layer = Layer.effect(MacSteps, make);
