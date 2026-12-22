import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { TaskTeachObserved } from "../backend/task-teach/teach-recorder";
import { TaskTeachRecorder } from "../backend/task-teach/teach-recorder";
import { TaskTeachService } from "./task-teach-service";

const AGENT = "agent-1";
const CLICK: TaskTeachObserved = { kind: "click", surface: "mac", target: { name: "Send", app: "Mail" } };

interface PendingStart {
  readonly emit: (observed: TaskTeachObserved) => void;
  readonly ready: () => void;
  readonly fail: () => void;
  readonly stopped: ReturnType<typeof vi.fn<() => void>>;
}

function slowMac() {
  const starts: PendingStart[] = [];
  const recorder = new TaskTeachRecorder();
  const unused = () => Effect.die(new Error("Not used."));
  const service = new TaskTeachService({
    recorder,
    browser: { startTeach: unused },
    linux: { viewerOpen: () => true },
    mac: {
      start: (_agentId, emit) =>
        Effect.callback<() => void, Error>((resume) => {
          const stopped = vi.fn<() => void>();
          starts.push({
            emit,
            stopped,
            ready: () => resume(Effect.succeed(stopped)),
            fail: () => resume(Effect.fail(new Error("The helper stopped."))),
          });
        }),
    },
    workflows: { create: unused, get: unused, startRun: unused, run: unused, saveGraph: unused },
    skills: { save: unused },
    agentName: () => "Agent",
    state: () => undefined,
  });
  const begin = async () => {
    const count = starts.length;
    const result = Effect.runPromise(service.start({ surface: "mac", agentId: AGENT }));
    result.catch(() => undefined);
    await vi.waitFor(() => expect(starts).toHaveLength(count + 1));
    const start = starts[count];
    if (!start) throw new Error("The helper did not start.");
    return { start, result };
  };
  return { service, begin };
}

describe("the Mac input listener of a recording", () => {
  it("stops when the owner stopped the recording before the listener was ready", async () => {
    const { service, begin } = slowMac();
    const { start, result } = await begin();
    service.stop(false);
    start.ready();
    expect((await result).phase).toBe("idle");
    expect(start.stopped).toHaveBeenCalledTimes(1);
  });

  it("puts no step of a stopped recording in the next one", async () => {
    const { service, begin } = slowMac();
    const first = await begin();
    service.stop(false);
    const second = await begin();
    first.start.ready();
    await first.result;
    second.start.ready();
    await second.result;
    first.start.emit(CLICK);
    expect(service.state().steps).toEqual([]);
    second.start.emit(CLICK);
    expect(service.state().steps).toHaveLength(1);
    expect(first.start.stopped).toHaveBeenCalledTimes(1);
    expect(second.start.stopped).not.toHaveBeenCalled();
    service.stop(false);
    expect(second.start.stopped).toHaveBeenCalledTimes(1);
  });

  it("keeps the next recording when the listener of a stopped one fails late", async () => {
    const { service, begin } = slowMac();
    const first = await begin();
    service.stop(false);
    const second = await begin();
    first.start.fail();
    await expect(first.result).rejects.toBeDefined();
    second.start.ready();
    expect((await second.result).phase).toBe("recording");
    service.dispose();
  });
});
