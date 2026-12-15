import type { AppFormat, AppTranslate } from "@marion/i18n";
import { currentText } from "@marion/ui/text";
import { chatClockTime, chatDayAge, formatChatTimestamp } from "./chat-timestamp";

export interface DayMarkerOptions {
  now?: Date;
  t?: AppTranslate;
  format?: AppFormat;
  gapMs?: number;
}

export function dayMarkerLabel(
  previousIso: string | undefined,
  currentIso: string,
  options: DayMarkerOptions = {},
): string | null {
  const current = new Date(currentIso);
  if (Number.isNaN(current.getTime())) return null;
  if (previousIso !== undefined) {
    const previous = new Date(previousIso);
    const sameDay = !Number.isNaN(previous.getTime()) && chatDayAge(previous, current) === 0;
    const longGap = options.gapMs !== undefined && current.getTime() - previous.getTime() >= options.gapMs;
    if (sameDay && !longGap) return null;
  }
  const now = options.now ?? new Date();
  const t = options.t ?? currentText().t;
  const format = options.format ?? currentText().format;
  if (chatDayAge(current, now) === 0) return t("chat.day.today", { time: chatClockTime(current, format) });
  return formatChatTimestamp(current, format, t, now);
}
