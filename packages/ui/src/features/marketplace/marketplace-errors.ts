import { matchingSourceKeys } from "@marion/i18n/source";
import { normalizeMessage } from "@marion/user-errors/reference";

export function isCatalogUnavailable(error: unknown): boolean {
  return matchingSourceKeys(normalizeMessage(error)).includes("error.marketplace.catalogUnavailable");
}
