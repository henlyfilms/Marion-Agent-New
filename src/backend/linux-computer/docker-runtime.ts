import type { DockerState, LinuxComputerState } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect, Semaphore } from "effect";
import {
  backgroundJob,
  backgroundScript,
  COMPUTER_AGENT_LABEL,
  COMPUTER_LABEL,
  COMPUTER_OWNER_LABEL,
  computerName,
  dockerRunArgs,
  engineDown,
  execArgs,
  isComputerAgentId,
  isComputerOwnerId,
  missingObject,
  networkCreateArgs,
  newJobId,
  normalizedKeys,
  openBrowserScript,
  outputTail,
  scrollAmount,
  shellCommandArgs,
  shellTimeoutSeconds,
  stopArgs,
  typeChunks,
  volumeCreateArgs,
} from "./computer-rules";
import {
  type ClickInput,
  ComputerFailed,
  type ComputerFailureCode,
  type ComputerRuntimeShape,
  type ComputerScreenshot,
  type ComputerStatus,
  type DragInput,
  type ScrollInput,
  type ShellInput,
  type ShellResult,
} from "./computer-runtime";
import type { DockerCli, DockerCliResult } from "./docker-cli";

const DETAIL_LIMIT = 300;
const SHORT_MS = 30_000;
const STATUS_MS = 8000;
const RUN_MS = 60_000;
const STOP_MS = 30_000;
const BACKGROUND_MS = 20_000;
const BROWSER_SETTLE_MS = 1500;
const POLL_MS = 400;
const DISPLAY_CHECK_MS = 3000;
const DESKTOP_WAIT_MS = 20_000;
const MOUSE_BUTTONS = { left: "1", middle: "2", right: "3" } as const;

export interface DockerRuntimeOptions {
  cli: DockerCli;
  image: string;
  owner: string;
  shareFolder(agentId: string): Effect.Effect<string | null>;
  mayStart?: (() => boolean) | undefined;
  startWaitMs?: number | undefined;
  now?: (() => number) | undefined;
}

function detail(text: string): string {
  const trimmed = text.trim().replace(/\s+/gu, " ");
  return trimmed.length > DETAIL_LIMIT ? `${trimmed.slice(0, DETAIL_LIMIT)}…` : trimmed;
}

function computerFailure(code: ComputerFailureCode, text = ""): ComputerFailed {
  switch (code) {
    case "docker-missing":
      return new ComputerFailed({ code, message: sourceText("error.computerUse.linuxDockerMissing") });
    case "docker-down":
      return new ComputerFailed({ code, message: sourceText("error.computerUse.linuxDockerDown") });
    case "image-missing":
      return new ComputerFailed({ code, message: sourceText("error.computerUse.linuxImageMissing") });
    case "memory-high":
      return new ComputerFailed({ code, message: sourceText("error.computerUse.linuxMemoryHigh") });
    case "invalid-input":
      return new ComputerFailed({ code, message: text });
    case "start-failed":
      return new ComputerFailed({
        code,
        message: sourceText("error.computerUse.linuxStartFailed", { detail: detail(text) }),
      });
    case "command-failed":
      return new ComputerFailed({
        code,
        message: sourceText("error.computerUse.linuxCommandFailed", { detail: detail(text) }),
      });
  }
}

const decoder = new TextDecoder();

function text(result: DockerCliResult): string {
  return decoder.decode(result.stdout);
}

function computerStatus(state: LinuxComputerState, error: string | null = null): ComputerStatus {
  return { state, error };
}

function parseGeometry(value: string): { width: number; height: number } | null {
  const match = /^(\d{2,5}) (\d{2,5})$/mu.exec(value);
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

export function makeDockerRuntime(options: DockerRuntimeOptions): ComputerRuntimeShape {
  const { cli } = options;
  const now = options.now ?? Date.now;
  const startWaitMs = options.startWaitMs ?? 45_000;
  const locks = new Map<string, Semaphore.Semaphore>();
  const errors = new Map<string, string>();
  const starting = new Set<string>();

  const lock = (agentId: string) => {
    const existing = locks.get(agentId);
    if (existing) return existing;
    const created = Semaphore.makeUnsafe(1);
    locks.set(agentId, created);
    return created;
  };

  const call = (args: readonly string[], timeoutMs: number = SHORT_MS, input?: Uint8Array) =>
    cli.run(args, { timeoutMs, input }).pipe(Effect.mapError(() => computerFailure("docker-missing")));

  const checked = Effect.fn("DockerRuntime.checked")(function* (
    args: readonly string[],
    timeoutMs: number = SHORT_MS,
    input?: Uint8Array,
  ) {
    const result = yield* call(args, timeoutMs, input);
    if (result.exitCode === 0) return result;
    if (engineDown(result.stderr)) return yield* computerFailure("docker-down");
    return yield* computerFailure("command-failed", result.timedOut ? "timeout" : result.stderr);
  });

  const validAgent = (agentId: string) =>
    isComputerAgentId(agentId)
      ? Effect.void
      : Effect.fail(computerFailure("invalid-input", sourceText("error.computerUse.linuxInvalidAgent")));

  const inspectRunning = Effect.fn("DockerRuntime.inspectRunning")(function* (agentId: string) {
    const result = yield* call(
      ["container", "inspect", "--format", "{{.State.Running}}", computerName(agentId)],
      STATUS_MS,
    );
    if (result.exitCode === 0) return text(result).trim() === "true";
    if (engineDown(result.stderr)) return yield* computerFailure("docker-down");
    if (missingObject(result.stderr)) return null;
    return yield* computerFailure("command-failed", result.stderr);
  });

  const exists = Effect.fn("DockerRuntime.exists")(function* (args: readonly string[]) {
    const result = yield* call(args, STATUS_MS);
    if (result.exitCode === 0) return true;
    if (engineDown(result.stderr)) return yield* computerFailure("docker-down");
    return false;
  });

  const exec = (agentId: string, argv: readonly string[], timeoutMs: number = SHORT_MS) =>
    checked(execArgs(agentId, argv), timeoutMs);

  const waitForDisplay = Effect.fn("DockerRuntime.waitForDisplay")(function* (agentId: string) {
    const deadline = now() + startWaitMs;
    while (now() < deadline) {
      const result = yield* call(execArgs(agentId, ["xdotool", "getdisplaygeometry"]), DISPLAY_CHECK_MS);
      if (result.exitCode === 0) return;
      if ((yield* inspectRunning(agentId)) !== true) break;
      yield* Effect.sleep(POLL_MS);
    }
    return yield* computerFailure("start-failed", sourceText("error.computerUse.linuxDisplayMissing"));
  });

  const waitForDesktop = Effect.fn("DockerRuntime.waitForDesktop")(function* (agentId: string) {
    const deadline = now() + DESKTOP_WAIT_MS;
    while (now() < deadline) {
      const result = yield* call(execArgs(agentId, ["pgrep", "-x", "xfce4-panel"]), DISPLAY_CHECK_MS);
      if (result.exitCode === 0) return;
      yield* Effect.sleep(POLL_MS);
    }
  });

  const create = Effect.fn("DockerRuntime.create")(function* (agentId: string) {
    if (!(yield* exists(["image", "inspect", options.image]))) return yield* computerFailure("image-missing");
    const name = computerName(agentId);
    if (!(yield* exists(["network", "inspect", name]))) yield* checked(networkCreateArgs(agentId));
    yield* checked(volumeCreateArgs(agentId, options.owner));
    const shareFolder = yield* options.shareFolder(agentId);
    const run = yield* call(dockerRunArgs({ agentId, image: options.image, shareFolder }), RUN_MS);
    if (run.exitCode === 0) return;
    if (/already in use/iu.test(run.stderr)) {
      yield* checked(["start", name]);
      return;
    }
    if (engineDown(run.stderr)) return yield* computerFailure("docker-down");
    return yield* computerFailure("start-failed", run.stderr);
  });

  const ensureUnlocked = Effect.fn("DockerRuntime.ensureUnlocked")(function* (agentId: string) {
    const running = yield* inspectRunning(agentId);
    if (running === true) return { agentId, name: computerName(agentId), started: false };
    if (options.mayStart?.() === false) return yield* computerFailure("memory-high");
    starting.add(agentId);
    yield* Effect.gen(function* () {
      if (running === null) yield* create(agentId);
      else yield* checked(["start", computerName(agentId)]);
      yield* waitForDisplay(agentId);
      yield* waitForDesktop(agentId);
    }).pipe(
      Effect.tapError((failure) => Effect.sync(() => errors.set(agentId, failure.message))),
      Effect.ensuring(Effect.sync(() => starting.delete(agentId))),
    );
    errors.delete(agentId);
    return { agentId, name: computerName(agentId), started: true };
  });

  const ensure: ComputerRuntimeShape["ensure"] = (agentId) =>
    validAgent(agentId).pipe(Effect.andThen(lock(agentId).withPermit(ensureUnlocked(agentId))));

  const onComputer = <A>(agentId: string, work: Effect.Effect<A, ComputerFailed>) =>
    ensure(agentId).pipe(Effect.andThen(work));

  const screenshotNow = Effect.fn("DockerRuntime.screenshotNow")(function* (agentId: string) {
    const result = yield* exec(agentId, [
      "bash",
      "-c",
      "xdotool getdisplaygeometry >&2 && import -window root -quality 70 jpeg:-",
    ]);
    const geometry = parseGeometry(result.stderr);
    if (!geometry || result.stdout.length === 0) return yield* computerFailure("command-failed", result.stderr);
    const screenshot: ComputerScreenshot = { jpeg: result.stdout, ...geometry };
    return screenshot;
  });

  const move = (x: number, y: number) => ["mousemove", String(x), String(y)];

  const runShell = Effect.fn("DockerRuntime.runShell")(function* (agentId: string, input: ShellInput) {
    if (input.background) {
      const job = backgroundJob(newJobId(now()));
      const started = yield* exec(agentId, ["bash", "-c", backgroundScript(job.job, input.command)], BACKGROUND_MS);
      const pid = text(started).trim();
      const result: ShellResult = { kind: "background", ...job, pid: /^\d+$/u.test(pid) ? pid : null };
      return result;
    }
    const seconds = shellTimeoutSeconds(input.timeoutSeconds);
    const result = yield* call(execArgs(agentId, shellCommandArgs(input.command, seconds)), (seconds + 15) * 1000);
    if (result.exitCode === null) return yield* computerFailure("command-failed", result.stderr || "timeout");
    if (engineDown(result.stderr)) return yield* computerFailure("docker-down");
    const finished: ShellResult = {
      kind: "finished",
      exitCode: result.exitCode,
      output: outputTail(`${text(result)}${result.stderr}`),
      timedOut: result.exitCode === 124 || result.exitCode === 137,
    };
    return finished;
  });

  const statusOf = Effect.fn("DockerRuntime.statusOf")(function* (agentId: string) {
    if (!isComputerAgentId(agentId)) return computerStatus("absent");
    if (starting.has(agentId)) return computerStatus("starting");
    const running = yield* inspectRunning(agentId);
    const error = errors.get(agentId) ?? null;
    if (running === true) return computerStatus("running");
    if (error !== null) return computerStatus("error", error);
    return computerStatus(running === null ? "absent" : "stopped");
  });

  const status: ComputerRuntimeShape["status"] = (agentId) =>
    statusOf(agentId).pipe(Effect.catch((failure) => Effect.succeed(computerStatus("error", failure.message))));

  const ignoreMissing = (args: readonly string[]) =>
    Effect.gen(function* () {
      const result = yield* call(args, STOP_MS);
      if (result.exitCode === 0 || missingObject(result.stderr)) return;
      if (engineDown(result.stderr)) return yield* computerFailure("docker-down");
      return yield* computerFailure("command-failed", result.stderr);
    });

  const running: ComputerRuntimeShape["running"] = () =>
    checked(["ps", "--filter", `label=${COMPUTER_LABEL}=1`, "--format", `{{.Label "${COMPUTER_AGENT_LABEL}"}}`]).pipe(
      Effect.map((result) =>
        text(result)
          .split("\n")
          .map((line) => line.trim())
          .filter(isComputerAgentId),
      ),
    );

  return {
    docker: () =>
      call(["info", "--format", "{{.ServerVersion}}"], STATUS_MS).pipe(
        Effect.map((result): DockerState => (result.exitCode === 0 ? "found" : "not-running")),
        Effect.catch(() => Effect.succeed<DockerState>("missing")),
      ),
    ensure,
    screenshot: (agentId) => onComputer(agentId, screenshotNow(agentId)),
    click: (agentId, input: ClickInput) =>
      onComputer(
        agentId,
        exec(agentId, [
          "xdotool",
          ...move(input.x, input.y),
          "click",
          "--repeat",
          input.double ? "2" : "1",
          MOUSE_BUTTONS[input.button],
        ]).pipe(Effect.asVoid),
      ),
    type: (agentId, value) =>
      onComputer(
        agentId,
        Effect.forEach(typeChunks(value), (chunk) =>
          exec(agentId, ["xdotool", "type", "--clearmodifiers", "--delay", "12", "--", chunk], 120_000),
        ).pipe(Effect.asVoid),
      ),
    key: (agentId, keys) => {
      const normalized = normalizedKeys(keys);
      if (normalized === null)
        return Effect.fail(computerFailure("invalid-input", sourceText("error.computerUse.linuxInvalidKeys")));
      return onComputer(agentId, exec(agentId, ["xdotool", "key", "--clearmodifiers", normalized]).pipe(Effect.asVoid));
    },
    scroll: (agentId, input: ScrollInput) =>
      onComputer(
        agentId,
        exec(agentId, [
          "xdotool",
          ...move(input.x, input.y),
          "click",
          "--repeat",
          String(scrollAmount(input.amount)),
          input.direction === "up" ? "4" : "5",
        ]).pipe(Effect.asVoid),
      ),
    drag: (agentId, input: DragInput) =>
      onComputer(
        agentId,
        exec(agentId, [
          "xdotool",
          ...move(input.startX, input.startY),
          "mousedown",
          "1",
          ...move(input.endX, input.endY),
          "mouseup",
          "1",
        ]).pipe(Effect.asVoid),
      ),
    openBrowser: (agentId, url) =>
      Effect.try({
        try: () => openBrowserScript(url),
        catch: () => computerFailure("invalid-input", sourceText("error.computerUse.linuxInvalidUrl")),
      }).pipe(
        Effect.andThen((script) => onComputer(agentId, exec(agentId, ["bash", "-c", script], BACKGROUND_MS))),
        Effect.andThen(Effect.sleep(BROWSER_SETTLE_MS)),
      ),
    shell: (agentId, input) => onComputer(agentId, runShell(agentId, input)),
    hibernate: (agentId) =>
      validAgent(agentId).pipe(
        Effect.andThen(
          lock(agentId).withPermit(
            Effect.gen(function* () {
              if ((yield* inspectRunning(agentId)) === true) yield* checked(stopArgs([computerName(agentId)]), STOP_MS);
            }),
          ),
        ),
      ),
    status,
    remove: (agentId, removeOptions) =>
      validAgent(agentId).pipe(
        Effect.andThen(
          lock(agentId).withPermit(
            Effect.gen(function* () {
              const name = computerName(agentId);
              yield* ignoreMissing(["rm", "--force", name]);
              yield* ignoreMissing(["network", "rm", name]);
              if (removeOptions.volume) yield* ignoreMissing(["volume", "rm", name]);
              errors.delete(agentId);
            }),
          ),
        ),
      ),
    running,
    stopAll: () =>
      running().pipe(
        Effect.andThen((agentIds) =>
          agentIds.length === 0
            ? Effect.void
            : checked(stopArgs(agentIds.map(computerName)), STOP_MS + agentIds.length * 1000).pipe(Effect.asVoid),
        ),
      ),
  };
}

export interface DockerComputerVolume {
  name: string;
  agentId: string;
  owner: string | null;
}

export function parseComputerVolumes(output: string): DockerComputerVolume[] {
  return output.split("\n").flatMap((line) => {
    const [name = "", agentId = "", owner = ""] = line.trim().split("\t");
    if (!isComputerAgentId(agentId) || name !== computerName(agentId)) return [];
    return [{ name, agentId, owner: isComputerOwnerId(owner) ? owner : null }];
  });
}

export function parseVolumeCreatedAt(output: string): Map<string, number> {
  const created = new Map<string, number>();
  for (const line of output.split("\n")) {
    const [name = "", stamp = ""] = line.trim().split("\t");
    const time = Date.parse(stamp);
    if (name && Number.isFinite(time)) created.set(name, time);
  }
  return created;
}

export const dockerVolumes = Effect.fn("DockerRuntime.volumes")(function* (cli: DockerCli) {
  const result = yield* cli.run(
    [
      "volume",
      "ls",
      "--filter",
      `label=${COMPUTER_LABEL}=1`,
      "--format",
      `{{.Name}}\t{{.Label "${COMPUTER_AGENT_LABEL}"}}\t{{.Label "${COMPUTER_OWNER_LABEL}"}}`,
    ],
    { timeoutMs: STATUS_MS },
  );
  if (result.exitCode !== 0) return yield* computerFailure("command-failed", result.stderr);
  return parseComputerVolumes(text(result));
});

export const dockerVolumeCreatedAt = Effect.fn("DockerRuntime.volumeCreatedAt")(function* (
  cli: DockerCli,
  names: readonly string[],
) {
  if (names.length === 0) return new Map<string, number>();
  const result = yield* cli.run(["volume", "inspect", "--format", "{{.Name}}\t{{.CreatedAt}}", ...names], {
    timeoutMs: STATUS_MS,
  });
  if (result.exitCode !== 0) return yield* computerFailure("command-failed", result.stderr);
  return parseVolumeCreatedAt(text(result));
});

export function dockerImageReady(cli: DockerCli, image: string) {
  return cli.run(["image", "inspect", "--format", "{{.Id}}", image], { timeoutMs: STATUS_MS }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.catch(() => Effect.succeed(false)),
  );
}
