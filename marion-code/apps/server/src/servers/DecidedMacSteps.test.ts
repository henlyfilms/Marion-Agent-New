import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type DecidedMacStep,
  EnvironmentId,
  MAC_STEP_OUTPUT_LIMIT,
  type MacStepDecision,
  ThreadId,
  TurnItemId,
} from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schedule from "effect/Schedule";
import { HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { PHONE_CLIENT_HEADER } from "../auth/PhoneWorkspaceGuard.ts";
import { REUSABLE_DEV_SESSION_PREFIX } from "../auth/ReusableDevAuth.ts";
import * as ServerConfig from "../config.ts";
import * as DecidedMacSteps from "./DecidedMacSteps.ts";
import { MacStepTimeLimit } from "./macStepProcess.ts";
import * as MacStepsHttp from "./macStepsHttp.ts";

type Steps = DecidedMacSteps.DecidedMacSteps["Service"];

const step = (command: string, id = command): MacStepDecision => ({
  environmentId: EnvironmentId.make("laptop"),
  threadId: ThreadId.make("chat"),
  turnItemId: TurnItemId.make(id),
  command,
  folder: null,
  allow: true,
});

const layerFiles = ServerConfig.layerTest(process.cwd(), { prefix: "mac-steps-" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);

/** A home folder of its own, and a server that ends with the scope, as at a restart. */
const setUp = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fileSystem.realPath(yield* fileSystem.makeTempDirectoryScoped());
  const start = Layer.build(Layer.fresh(DecidedMacSteps.layer)).pipe(
    Effect.map((context): Steps => Context.get(context, DecidedMacSteps.DecidedMacSteps)),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {
      USER: "owner",
      LANG: "en_US.UTF-8",
      PATH: "/secret/bin",
      MARION_CODE_AUTH_TOKEN: "secret-token",
      ANTHROPIC_API_KEY: "secret-key",
    }),
  );
  const read = (name: string) => fileSystem.readFileString(path.join(home, name));
  const exists = (name: string) => fileSystem.exists(path.join(home, name));
  return { home, start, read, exists, fileSystem, path };
});

const again = { schedule: Schedule.spaced("20 millis"), times: 400 } as const;
const answered = (steps: Steps, id: string) =>
  steps.list.pipe(
    Effect.map((listed) => listed.find(({ turnItemId }) => turnItemId === id)?.answer ?? null),
    Effect.filterOrFail((answer) => answer !== null),
    Effect.retry(again),
  );
const resultOf = (answer: DecidedMacStep["answer"]) => {
  if (answer?.type !== "ran") throw new Error("The step did not run");
  return answer.result;
};
const run = Effect.fnUntraced(function* (steps: Steps, decision: MacStepDecision) {
  yield* steps.decide(decision);
  return resultOf(yield* answered(steps, decision.turnItemId));
});

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = (pid: number) =>
  Effect.sync(() => isAlive(pid)).pipe(
    Effect.filterOrFail((alive) => !alive),
    Effect.retry(again),
  );

it.layer(layerFiles, { excludeTestServices: true })("decided Mac steps", (it) => {
  it.effect("runs exactly the given text, in the home folder, without this server's secrets", () =>
    Effect.gen(function* () {
      const { home, start } = yield* setUp;
      const steps = yield* start;
      const text = `printf '%s|' "a  b" 'c"d' '$HOME' "\u202e"\nprintf '%s\\n' "\${0##*/}"; pwd; env`;
      const result = yield* run(steps, step(text));
      assert.deepInclude(result, { outcome: "finished", exitCode: 0, outputCut: false });
      assert.include(result.output, `a  b|c"d|$HOME|\u202e|`);
      assert.include(result.output, `\n${home}\n`);
      assert.include(result.output, `HOME=${home}`);
      assert.include(result.output, "USER=owner");
      assert.notInclude(result.output, "secret");
    }),
  );

  it.effect("uses the given folder, and starts nothing when it is not there", () =>
    Effect.gen(function* () {
      const { home, start, fileSystem, path } = yield* setUp;
      const steps = yield* start;
      yield* fileSystem.makeDirectory(path.join(home, "work"));
      const inside = yield* run(steps, { ...step("pwd", "inside"), folder: "~/work" });
      assert.include(inside.output, path.join(home, "work"));
      const missing = yield* run(steps, { ...step("touch ~/ran", "missing"), folder: "~/nothing" });
      assert.equal(missing.outcome, "not_started");
      assert.isFalse(yield* fileSystem.exists(path.join(home, "ran")));
    }),
  );

  it.effect("reports a failed command and only the end of a long output", () =>
    Effect.gen(function* () {
      const steps = yield* (yield* setUp).start;
      const result = yield* run(steps, step("yes line | head -n 50000; echo last; exit 7"));
      assert.deepInclude(result, { outcome: "finished", exitCode: 7, outputCut: true });
      assert.isAtMost(result.output.length, MAC_STEP_OUTPUT_LIMIT);
      assert.isTrue(result.output.endsWith("last\n"));
    }),
  );

  it.effect("runs once for two windows, a second click and a restart", () =>
    Effect.gen(function* () {
      const { start, read } = yield* setUp;
      const ask = step("echo once >> ~/count", "once");
      yield* Effect.scoped(
        Effect.gen(function* () {
          const steps = yield* start;
          yield* Effect.all(
            Array.from({ length: 5 }, () => steps.decide(ask)),
            { concurrency: "unbounded" },
          );
          yield* answered(steps, "once");
          yield* steps.decide(ask);
          yield* steps.decide({ ...ask, command: "echo other >> ~/count" });
        }),
      );
      const steps = yield* start;
      assert.equal(resultOf((yield* steps.decide(ask)).answer).exitCode, 0);
      yield* steps.reported(ask);
      assert.deepEqual(
        (yield* steps.list).filter(({ turnItemId }) => turnItemId === "once"),
        [],
      );
      assert.equal(resultOf((yield* steps.decide(ask)).answer).outcome, "finished");
      assert.equal(yield* read("count"), "once\n");
    }),
  );

  it.effect("never runs a step after Don't allow", () =>
    Effect.gen(function* () {
      const { start, exists } = yield* setUp;
      const ask = step("touch ~/ran", "refused");
      const first = yield* start;
      assert.deepEqual((yield* first.decide({ ...ask, allow: false })).answer, {
        type: "declined",
      });
      const steps = yield* start;
      assert.deepEqual((yield* steps.decide(ask)).answer, { type: "declined" });
      assert.isFalse(yield* exists("ran"));
    }),
  );

  it.effect("says that the result is unknown after a crash, and does not run again", () =>
    Effect.gen(function* () {
      const { start, exists, fileSystem, path } = yield* setUp;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const folder = path.join(stateDir, "mac-steps");
      const ask = step("touch ~/ran", "crashed");
      const files = fileSystem
        .exists(folder)
        .pipe(
          Effect.flatMap((there) =>
            there ? fileSystem.readDirectory(folder) : Effect.succeed([]),
          ),
        );
      const before = new Set(yield* files);
      yield* (yield* start).decide({ ...ask, allow: false });
      const [name] = (yield* files).filter((file) => !before.has(file));
      const file = path.join(folder, name!);
      const { allow: _, ...asked } = ask;
      yield* fileSystem.writeFileString(
        file,
        JSON.stringify({ step: { ...asked, answer: null }, reported: false }),
      );
      const steps = yield* start;
      assert.equal(resultOf(yield* answered(steps, "crashed")).outcome, "unknown");
      assert.equal(resultOf((yield* steps.decide(ask)).answer).outcome, "unknown");

      yield* fileSystem.writeFileString(file, "{");
      yield* steps.decide(ask).pipe(Effect.flip);
      assert.isFalse(yield* exists("ran"));
      yield* fileSystem.remove(file);
    }),
  );

  const lasting = (name: string) =>
    `trap '' TERM; (trap '' TERM; sleep 60) & echo $! > ~/${name}; echo started; wait; sleep 60`;
  const childOf = (
    read: (name: string) => Effect.Effect<string, PlatformError.PlatformError>,
    name: string,
  ) =>
    read(name).pipe(
      Effect.map((text) => Number(text.trim())),
      Effect.filterOrFail((pid) => pid > 0),
      Effect.retry(again),
    );

  it.effect(
    "ends everything that a step started: on Stop, at the limit and at the end",
    () =>
      Effect.gen(function* () {
        const { start, read } = yield* setUp;
        const steps = yield* start;
        yield* steps.decide(step(lasting("stopped"), "stop"));
        const stopped = yield* childOf(read, "stopped");
        assert.isTrue(isAlive(stopped));
        yield* steps.stop(step("", "stop"));
        assert.deepInclude(resultOf(yield* answered(steps, "stop")), {
          outcome: "stopped",
          exitCode: null,
          output: "started\n",
        });
        yield* gone(stopped);

        const hurried = yield* start.pipe(Effect.provideService(MacStepTimeLimit, "1 second"));
        const late = yield* run(hurried, step(lasting("late"), "limit"));
        assert.equal(late.outcome, "timed_out");
        yield* gone(yield* childOf(read, "late"));

        const left = yield* run(steps, step("sleep 60 & echo $! > ~/left", "left"));
        assert.equal(left.outcome, "finished");
        yield* gone(yield* childOf(read, "left"));
      }),
    30_000,
  );

  it.effect(
    "ends a running step when this server closes",
    () =>
      Effect.gen(function* () {
        const { start, read } = yield* setUp;
        const pid = yield* Effect.scoped(
          Effect.gen(function* () {
            yield* (yield* start).decide(step(lasting("closing"), "closing"));
            return yield* childOf(read, "closing");
          }),
        );
        yield* gone(pid);
        const steps = yield* start;
        assert.equal(resultOf(yield* answered(steps, "closing")).outcome, "unknown");
      }),
    30_000,
  );
});

it.live("takes a decision only from the window in Marion Agent on this Mac", () =>
  Effect.gen(function* () {
    const decided: Array<MacStepDecision> = [];
    let sessionId = "phone-session";
    const auth = yield* Layer.build(
      Layer.mock(EnvironmentAuth.EnvironmentAuth)({
        authenticateHttpRequest: () => Effect.sync(() => ({ sessionId }) as never),
      }),
    );
    const { handler, dispose } = HttpRouter.toWebHandler(
      MacStepsHttp.layerRoutes.pipe(
        Layer.provide(
          Layer.mock(DecidedMacSteps.DecidedMacSteps)({
            decide: ({ allow, ...asked }) =>
              Effect.sync(() => {
                decided.push({ ...asked, allow });
                return { ...asked, answer: null };
              }),
          }),
        ),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const ask = step("echo  hi\n", "exact");
    const post = (headers: Record<string, string> = {}, body: unknown = ask) =>
      Effect.promise(() =>
        handler(
          new Request("http://127.0.0.1:3773/api/marion-agent/servers/step/decide", {
            method: "POST",
            headers: {
              host: "127.0.0.1:3773",
              origin: "http://127.0.0.1:3773",
              "content-type": "application/json",
              ...headers,
            },
            body: JSON.stringify(body),
          }),
          auth as never,
        ),
      ).pipe(Effect.map(({ status }) => status));

    assert.equal(yield* post(), 403);
    sessionId = `${REUSABLE_DEV_SESSION_PREFIX}window`;
    assert.equal(yield* post({ origin: "https://example.com" }), 403);
    assert.equal(yield* post({ [PHONE_CLIENT_HEADER]: "1" }), 403);
    assert.equal(yield* post({}, { ...ask, command: "echo \0" }), 400);
    assert.equal(yield* post({}, { ...ask, folder: "relative" }), 400);
    assert.deepEqual(decided, []);
    assert.equal(yield* post(), 200);
    assert.deepEqual(decided, [ask]);
  }).pipe(Effect.scoped),
);
