import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";

export class CatalogUnavailable extends Schema.TaggedError<CatalogUnavailable>()("CatalogUnavailable", {
  cause: Schema.Defect(),
}) {}

function unavailable(): Effect.Effect<never, CatalogUnavailable> {
  return Effect.suspend(() =>
    Effect.fail(new CatalogUnavailable({ cause: new Error(sourceText("error.marketplace.catalogUnavailable")) })),
  );
}

export interface CatalogSource {
  requestAuthorized<T>(
    path: string,
    init: RequestInit,
    decoder: (value: unknown) => T,
    timeoutMs?: number,
  ): Effect.Effect<T, CatalogUnavailable>;
  downloadAuthorized(path: string): Effect.Effect<Uint8Array, CatalogUnavailable>;
  resolveApiUrl(path: string): string;
}

export const offlineCatalog: CatalogSource = {
  requestAuthorized: () => unavailable(),
  downloadAuthorized: () => unavailable(),
  resolveApiUrl: (path) => path,
};
