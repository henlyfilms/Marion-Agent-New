import type { TranslatedLocale } from "./locale";
import type { PartialTranslation } from "./message";
import { type AppMessages, en } from "./messages/en/index";

export function appTranslation(_locale: TranslatedLocale): PartialTranslation<AppMessages> | undefined {
  return en;
}
