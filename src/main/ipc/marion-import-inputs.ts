import {
  type ApplyMarionImportInput,
  MARION_IMPORT_NORMALIZATIONS,
  type MarionImportNormalizationId,
} from "@openbot/contracts/ipc";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { isObject, requireString } from "./validation";

function normalizations(value: unknown): MarionImportNormalizationId[] {
  if (!Array.isArray(value) || value.length > MARION_IMPORT_NORMALIZATIONS.length)
    throw new Error("The import choices are invalid.");
  const chosen = value.map((entry) => {
    if (!isOneOf(MARION_IMPORT_NORMALIZATIONS, entry)) throw new Error("The import choices are invalid.");
    return entry;
  });
  if (new Set(chosen).size !== chosen.length) throw new Error("The import choices are invalid.");
  return chosen;
}

export function parseApplyMarionImportInput(value: unknown): ApplyMarionImportInput {
  if (!isObject(value)) throw new Error("The import request is required.");
  return { token: requireString(value.token, "token"), normalizations: normalizations(value.normalizations) };
}
