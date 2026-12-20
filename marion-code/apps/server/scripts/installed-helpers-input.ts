import * as Schema from "effect/Schema";

const RequestSchema = Schema.Struct({
  entry: Schema.String,
  args: Schema.Array(Schema.String),
  environment: Schema.Record(Schema.String, Schema.String),
  maxOldGenerationSizeMb: Schema.optionalKey(Schema.Number),
  maxStdoutBytes: Schema.optionalKey(Schema.Number),
});
export const InputSchema = Schema.Struct({
  outputPath: Schema.String,
  cases: Schema.Array(
    Schema.Struct({ name: Schema.String, legacy: RequestSchema, current: RequestSchema }),
  ),
});

export type ProbeCase = (typeof InputSchema.Type)["cases"][number];
