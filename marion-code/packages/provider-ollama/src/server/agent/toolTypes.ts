import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class ToolFailure extends Schema.TaggedError<ToolFailure>()("ToolFailure", {
  detail: Schema.String,
}) {
  override get message(): string {
    return this.detail;
  }
}

export class ToolArgumentsError extends Schema.TaggedError<ToolArgumentsError>()(
  "ToolArgumentsError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface FileChange {
  readonly operation: "add" | "modify";
  readonly path: string;
  readonly patch: string | undefined;
}

export interface ToolView {
  readonly title: string;
  readonly kind: "read" | "search" | "edit" | "execute" | "think" | "other";
  readonly rawInput: Schema.Json;
  readonly path?: string;
  readonly change?: FileChange;
  readonly fromMcpServer?: true;
}

export interface ToolResult {
  readonly text: string;
  readonly failed: boolean;
  readonly rawOutput?: Schema.Json;
}

export type ReportProgress = (rawOutput: Schema.Json) => Effect.Effect<void>;

export interface PreparedTool<R> {
  readonly view: ToolView;
  readonly asksPermission: boolean;
  readonly run: (report: ReportProgress) => Effect.Effect<ToolResult, ToolFailure, R>;
}
