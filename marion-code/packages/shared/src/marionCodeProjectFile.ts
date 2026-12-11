import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  LEGACY_PROJECT_FILE_NAME,
  MarionCodeProjectFile,
  MARION_CODE_PROJECT_FILE_NAME,
  MARION_CODE_PROJECT_FILE_SCHEMA_URL,
} from "@marion-code/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const readProjectFileWithFallback = <A, E, R>(
  read: (fileName: string) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  read(MARION_CODE_PROJECT_FILE_NAME).pipe(
    Effect.catch((error) => read(LEGACY_PROJECT_FILE_NAME).pipe(Effect.mapError(() => error))),
  );

export const readFirstProjectFile = <A, E, R>(
  read: (fileName: string) => Effect.Effect<A, E, R>,
  found: (result: A) => boolean,
): Effect.Effect<A, E, R> =>
  read(MARION_CODE_PROJECT_FILE_NAME).pipe(
    Effect.filterOrElse(found, () => read(LEGACY_PROJECT_FILE_NAME)),
  );

export const MarionCodeProjectFileFromJson = fromLenientJson(MarionCodeProjectFile);

const decodeMarionCodeProjectFile = Schema.decodeExit(MarionCodeProjectFileFromJson);

export function parseMarionCodeProjectFile(contents: string): MarionCodeProjectFile | null {
  const decoded = decodeMarionCodeProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildMarionCodeProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(MarionCodeProjectFile, {
    onExcessProperty: "error",
  });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: MARION_CODE_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
