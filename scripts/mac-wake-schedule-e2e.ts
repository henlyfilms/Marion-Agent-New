import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import type { SleepWindow } from "../src/backend/routine-store";
import { AppBehaviorService } from "../src/main/app-behavior-service";
import { RoutineWake } from "../src/main/routine-wake";
import {
  parseRepeatingWakes,
  type RepeatingWake,
  RoutineWakePlanner,
  WakeScheduleReadFailed,
} from "../src/main/wake-schedule";

const OUT = resolve(import.meta.dirname, "../.marion-build/mac-wake-schedule-e2e");
const report: { checks: string[]; passed: boolean; error?: string } = { checks: [], passed: false };
const root = await mkdtemp(join(tmpdir(), "marion-wake-schedule-"));

const SCHEDULE = `Repeating power events:
  wakepoweron at 2:55AM every day
  sleep at 11:00PM every day
Scheduled power events:
 [0]  wake at 12/14/2026 17:16:57 by 'com.apple.alarm.user-invisible'
`;

function planner(input: { run: Date | null; battery?: boolean; wakes?: RepeatingWake[] | "unreadable" }) {
  let reads = 0;
  const made = new RoutineWakePlanner({
    nextNightRun: () => input.run,
    onBattery: () => input.battery === true,
    reader: {
      repeatingWakes: () =>
        Effect.suspend(() => {
          reads += 1;
          return input.wakes === "unreadable"
            ? Effect.fail(new WakeScheduleReadFailed({ cause: new Error("not permitted") }))
            : Effect.succeed(input.wakes ?? []);
        }),
    },
  });
  return { status: () => Effect.runPromise(made.status()), reads: () => reads, made };
}

try {
  assert.deepEqual(parseRepeatingWakes(SCHEDULE), [{ minute: 175, days: "every day" }]);
  assert.deepEqual(parseRepeatingWakes("  wakeorpoweron at 12:05AM weekdays only\n  wake at 12:30PM weekends only\n"), [
    { minute: 5, days: "weekdays only" },
    { minute: 750, days: "weekends only" },
  ]);
  assert.deepEqual(parseRepeatingWakes(""), []);
  report.checks.push("The repeating wake times of the Mac are read, and one-time events of other apps are not");

  const thursday = new Date(2026, 11, 17, 3, 0);
  const saturday = new Date(2026, 11, 19, 3, 0);
  const daily: RepeatingWake = { minute: 175, days: "every day" };
  const runAt = thursday.toISOString();
  const command = "sudo pmset repeat wakeorpoweron MTWRFSU 02:55:00";
  assert.deepEqual(await planner({ run: null }).status(), { state: "no-routine" });
  const battery = planner({ run: thursday, battery: true });
  assert.deepEqual(await battery.status(), { state: "on-battery", runAt });
  assert.equal(battery.reads(), 0);
  assert.deepEqual(await planner({ run: thursday }).status(), { state: "needs-command", runAt, command });
  assert.deepEqual(await planner({ run: thursday, wakes: "unreadable" }).status(), {
    state: "needs-command",
    runAt,
    command,
  });
  assert.deepEqual(await planner({ run: thursday, wakes: [daily] }).status(), { state: "ready", runAt });
  const weekdays: RepeatingWake = { minute: 175, days: "weekdays only" };
  assert.equal((await planner({ run: thursday, wakes: [weekdays] }).status()).state, "ready");
  assert.equal((await planner({ run: saturday, wakes: [weekdays] }).status()).state, "needs-command");
  assert.equal((await planner({ run: thursday, wakes: [{ ...daily, minute: 185 }] }).status()).state, "needs-command");
  assert.equal((await planner({ run: thursday, wakes: [{ ...daily, minute: 60 }] }).status()).state, "needs-command");
  const midnight = await planner({ run: new Date(2026, 11, 17, 0, 2) }).status();
  assert.equal(midnight.state === "needs-command" && midnight.command.endsWith("23:57:00"), true);
  report.checks.push("The state names the routine, the battery, a wake time that is set, or the exact command to run");

  const path = join(root, "behavior.json");
  const open = () =>
    new AppBehaviorService({
      path,
      loginItem: null,
      offersBackground: true,
      menuBar: true,
      offersKeepAwake: true,
      offersQuitGuard: true,
      routineWakeStatus: planner({ run: thursday }).made.status,
    });
  const behavior = open();
  await Effect.runPromise(behavior.load());
  const first = await Effect.runPromise(behavior.get());
  assert.equal(first.wakeForRoutines, false, "The setting is off by default.");
  assert.equal(first.routineWakeStatus, null);
  const on = await Effect.runPromise(behavior.set({ wakeForRoutines: true }));
  assert.equal(on.routineWakeStatus?.state, "needs-command");
  assert.equal(JSON.parse(await readFile(path, "utf8")).wakeForRoutines, true);
  const reopened = open();
  await Effect.runPromise(reopened.load());
  assert.equal((await Effect.runPromise(reopened.get())).wakeForRoutines, true);
  report.checks.push("The setting is off by default, is saved, and shows the state only when it is on");

  const windows: (SleepWindow | undefined)[] = [];
  let suspends = 0;
  let online = true;
  const wake = new RoutineWake({
    routines: {
      suspendRoutines: () => {
        suspends += 1;
      },
      resumeRoutines: (slept) => {
        windows.push(slept);
      },
    },
    isOnline: () => online,
    pollMs: 5,
  });
  const settle = () => new Promise((done) => setTimeout(done, 80));
  wake.resume();
  await settle();
  assert.equal(windows.length, 1);
  assert.equal(windows[0], undefined, "A resume without a sleep skips nothing.");
  online = false;
  wake.suspend();
  const asleepAt = Date.now();
  await settle();
  wake.suspend();
  await settle();
  const wokeAt = Date.now();
  wake.resume();
  await settle();
  assert.equal(windows.length, 1, "The timers wait for the network.");
  online = true;
  await settle();
  const slept = windows[1];
  assert.ok(slept && Math.abs(slept.since.getTime() - asleepAt) < 40, "The sleep starts at the first suspend.");
  assert.ok(Math.abs(slept.until.getTime() - wokeAt) < 40, "The sleep ends at the wake, not when the network is back.");
  wake.resume();
  await settle();
  assert.deepEqual([windows.length, windows[2], suspends], [3, undefined, 2]);
  wake.dispose();
  report.checks.push("The wake gives the routines the time from the first suspend to the wake, one time");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
