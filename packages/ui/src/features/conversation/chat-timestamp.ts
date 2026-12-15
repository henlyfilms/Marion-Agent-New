import type { AppFormat, AppTranslate } from "@marion/i18n";
import { currentText } from "../../text";

const DAY_MS = 86_400_000;

function startOfDay(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

export function chatDayAge(date: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
}

export function chatClockTime(date: Date, format: AppFormat = currentText().format): string {
  return format.date(date, { hour: "numeric", minute: "2-digit" });
}

function chatDate(date: Date, now: Date, format: AppFormat): string {
  return date.getFullYear() === now.getFullYear()
    ? format.date(date, { weekday: "short", month: "short", day: "numeric" })
    : format.date(date, { month: "short", day: "numeric", year: "numeric" });
}

export function formatChatTimestamp(
  date: Date,
  format: AppFormat = currentText().format,
  t: AppTranslate = currentText().t,
  now: Date = new Date(),
): string {
  const time = chatClockTime(date, format);
  const age = chatDayAge(date, now);
  if (age === 0) return time;
  if (age === 1) return t("chat.day.yesterday", { time });
  return t("chat.day.date", { date: chatDate(date, now, format), time });
}
