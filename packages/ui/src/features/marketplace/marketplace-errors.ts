import { matchingSourceKeys } from "@openbot/i18n/source";
import { normalizeMessage } from "@openbot/user-errors/reference";

export function isCatalogUnavailable(error: unknown): boolean {
  return matchingSourceKeys(normalizeMessage(error)).includes("error.marketplace.catalogUnavailable");
}
