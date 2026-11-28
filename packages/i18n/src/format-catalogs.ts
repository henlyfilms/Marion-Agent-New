import type { TranslatedLocale } from "./locale";
import type { PartialTranslation } from "./message";
import { messages as en } from "./messages/en/format";

export function formatTranslation(_locale: TranslatedLocale): PartialTranslation<typeof en> | undefined {
  return en;
}
