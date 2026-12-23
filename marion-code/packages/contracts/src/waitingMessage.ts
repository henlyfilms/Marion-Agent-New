import * as Schema from "effect/Schema";

import { CommandId, EnvironmentId, MessageId, NonNegativeInt, ThreadId } from "./baseSchemas.ts";
import { UploadChatAttachment } from "./chatAttachment.ts";
import { OrchestrationMessageContext } from "./composerContext.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

/**
 * A reply to a chat on a computer that does not answer now. This Mac keeps it and sends it under
 * the same command id until that computer has it, so it arrives once, however often it is sent.
 */
export const WaitingMessage = Schema.Struct({
  messageId: MessageId.check(Schema.isPattern(/^[\w-]{1,100}$/u)),
  commandId: CommandId,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  createdAt: Schema.String,
  text: Schema.String,
  /** What the owner typed, for taking the message back into the composer. */
  draftText: Schema.String,
  context: Schema.optionalKey(OrchestrationMessageContext),
  attachments: Schema.Array(UploadChatAttachment),
  modelSelection: ModelSelection,
  titleSeed: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  freshContext: Schema.Boolean,
  /** It was on its way when the connection ended, so that computer may have it already. */
  tried: Schema.Boolean,
  /** Why that computer refused the message. It then waits for the owner. */
  refusal: Schema.NullOr(Schema.String),
});
export type WaitingMessage = typeof WaitingMessage.Type;

export const StoredWaitingMessage = Schema.Struct({
  order: NonNegativeInt,
  message: WaitingMessage,
});
export type StoredWaitingMessage = typeof StoredWaitingMessage.Type;
