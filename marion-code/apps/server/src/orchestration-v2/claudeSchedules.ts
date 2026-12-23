import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const CREATE_CRON = "CronCreate";
const DELETE_CRON = "CronDelete";
const WAKE_UP = "ScheduleWakeup";

/** Parts of the transcript lines that say something about planned work. */
export const SCHEDULE_MARKS = [
  ...[CREATE_CRON, DELETE_CRON, WAKE_UP].map((name) => `"name":"${name}"`),
  '"humanSchedule":',
  '"scheduledFor":',
  '"is_error":true',
];

const LATE_MS = 2 * 60_000;
const LONGEST_WAKE_UP_MS = 60 * 60_000;
const LONGEST_CRON_MS = 8 * 24 * 60 * 60_000;

const Part = Schema.Struct({
  type: Schema.optionalKey(Schema.Unknown),
  id: Schema.optionalKey(Schema.Unknown),
  name: Schema.optionalKey(Schema.Unknown),
  input: Schema.optionalKey(Schema.Unknown),
  tool_use_id: Schema.optionalKey(Schema.Unknown),
  is_error: Schema.optionalKey(Schema.Unknown),
});

const Line = Schema.fromJsonString(
  Schema.Struct({
    timestamp: Schema.optionalKey(Schema.Unknown),
    message: Schema.optionalKey(Schema.Unknown),
    toolUseResult: Schema.optionalKey(Schema.Unknown),
  }),
);

const decodeLine = Schema.decodeUnknownOption(Line);
const decodeMessage = Schema.decodeUnknownOption(
  Schema.Struct({ content: Schema.Array(Schema.Unknown) }),
);
const decodePart = Schema.decodeUnknownOption(Part);
const decodeDeletedCron = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String }));
const decodeCron = Schema.decodeUnknownOption(
  Schema.Struct({
    id: Schema.String,
    recurring: Schema.Boolean,
    nextFireAt: Schema.optionalKey(Schema.Number),
  }),
);
const decodeWakeUp = Schema.decodeUnknownOption(Schema.Struct({ scheduledFor: Schema.Number }));

interface Plan {
  readonly tool: string;
  readonly until: number;
  readonly cronId?: string;
}

/**
 * Says if a Claude session still has a wake-up or a timer ahead. The lines come from its transcript.
 * A line that nobody can read counts as planned work, so the session stays open.
 */
export function hasPendingSchedule(lines: string, nowMs: number): boolean {
  const plans = new Map<string, Plan>();
  const deletes = new Map<string, string>();
  for (const text of lines.split("\n")) {
    if (text.trim() === "") continue;
    const line = decodeLine(text);
    if (Option.isNone(line)) return true;
    const { message, timestamp, toolUseResult } = line.value;
    const written = typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;
    const at = Number.isNaN(written) ? nowMs : written;
    const content = Option.match(decodeMessage(message), {
      onNone: () => [],
      onSome: (decoded) => decoded.content,
    });
    for (const entry of content) {
      const part = Option.getOrUndefined(decodePart(entry));
      if (part === undefined) continue;
      if (part.type === "tool_use" && typeof part.id === "string") {
        if (part.name === CREATE_CRON) {
          plans.set(part.id, { tool: CREATE_CRON, until: at + LONGEST_CRON_MS });
        } else if (part.name === WAKE_UP) {
          plans.set(part.id, { tool: WAKE_UP, until: at + LONGEST_WAKE_UP_MS });
        } else if (part.name === DELETE_CRON) {
          const cron = decodeDeletedCron(part.input);
          if (Option.isSome(cron)) deletes.set(part.id, cron.value.id);
        }
      }
      if (part.type !== "tool_result" || typeof part.tool_use_id !== "string") continue;
      if (part.is_error === true) {
        plans.delete(part.tool_use_id);
        deletes.delete(part.tool_use_id);
        continue;
      }
      const plan = plans.get(part.tool_use_id);
      if (plan?.tool === CREATE_CRON) {
        const cron = decodeCron(toolUseResult);
        if (Option.isNone(cron)) continue;
        const { id, nextFireAt, recurring } = cron.value;
        plans.set(part.tool_use_id, {
          tool: CREATE_CRON,
          until: recurring || nextFireAt === undefined ? plan.until : nextFireAt,
          cronId: id,
        });
      } else if (plan?.tool === WAKE_UP) {
        const wakeUp = decodeWakeUp(toolUseResult);
        if (Option.isSome(wakeUp)) {
          plans.set(part.tool_use_id, { tool: WAKE_UP, until: wakeUp.value.scheduledFor });
        }
      }
    }
  }
  const deleted = new Set(deletes.values());
  const lastWakeUp = [...plans].findLast(([, { tool }]) => tool === WAKE_UP)?.[0];
  return [...plans].some(
    ([id, { cronId, tool, until }]) =>
      until + LATE_MS > nowMs &&
      (tool === WAKE_UP ? id === lastWakeUp : cronId === undefined || !deleted.has(cronId)),
  );
}
