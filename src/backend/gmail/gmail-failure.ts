import { Schema } from "effect";

const GMAIL_FAILURE_REASONS = ["refused", "unreachable", "slow", "no-password", "gone", "invalid"] as const;

export class GmailFailure extends Schema.TaggedError<GmailFailure>()("GmailFailure", {
  reason: Schema.Literals(GMAIL_FAILURE_REASONS),
  message: Schema.String,
}) {}
