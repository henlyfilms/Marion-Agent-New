import { Schema } from "effect";
import { causeHelpers } from "../backend/effect-boundary";

export class DiagnosticsOperationFailure extends Schema.TaggedError<DiagnosticsOperationFailure>()(
  "DiagnosticsOperationFailure",
  {
    cause: Schema.Defect(),
  },
) {}

export const {
  io: diagnosticsIO,
  sync: diagnosticsSync,
  rewrap: toDiagnosticsOperationFailure,
} = causeHelpers(DiagnosticsOperationFailure);
