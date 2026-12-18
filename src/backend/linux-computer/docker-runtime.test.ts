import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";
import { computerName } from "./computer-rules";
import { type DockerCli, DockerCliMissing, type DockerCliResult, dockerEnvironment } from "./docker-cli";
import { makeDockerRuntime, parseComputerVolumes, parseVolumeCreatedAt } from "./docker-runtime";

const AGENT = "agent-7";
const NAME = computerName(AGENT);
const ENGINE_DOWN =
  "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running";

type Answer = Partial<DockerCliResult> | "missing";

function fakeCli(answer: (args: readonly string[]) => Answer) {
  const calls: string[][] = [];
  const cli: DockerCli = {
    run: (args) =>
      Effect.suspend(() => {
        calls.push([...args]);
        const result = answer(args);
        if (result === "missing") return Effect.fail(new DockerCliMissing());
        return Effect.succeed({ exitCode: 0, stdout: new Uint8Array(), stderr: "", timedOut: false, ...result });
      }),
  };
  return { cli, calls };
}

const out = (text: string) => ({ stdout: new TextEncoder().encode(text) });

function freshDocker() {
  let created = false;
  return fakeCli((args) => {
    const [command, sub] = args;
    if (command === "container" && sub === "inspect")
      return created ? out("true\n") : { exitCode: 1, stderr: `Error: No such container: ${NAME}` };
    if (command === "network" && sub === "inspect") return { exitCode: 1, stderr: "network not found" };
    if (command === "run") {
      created = true;
      return out("abc\n");
    }
    if (command === "exec" && args.includes("bash")) return { ...out("JPEG"), stderr: "1280 800\n" };
    return {};
  });
}

const runtimeFor = (cli: DockerCli, shareFolder: string | null = "/Users/me/A/Linux computer share") =>
  makeDockerRuntime({
    cli,
    image: "marion-agent-desktop:1",
    owner: "0123456789abcdef",
    shareFolder: () => Effect.succeed(shareFolder),
  });

describe("makeDockerRuntime", () => {
  it("creates the network, volume and container once, then reuses it", async () => {
    const { cli, calls } = freshDocker();
    const runtime = runtimeFor(cli);
    const first = await Effect.runPromise(runtime.ensure(AGENT));
    expect(first).toEqual({ agentId: AGENT, name: NAME, started: true });
    const commands = calls.map((args) => args.slice(0, 2).join(" "));
    expect(commands).toContain("network create");
    expect(commands).toContain("volume create");
    expect(calls.find((args) => args[0] === "volume" && args[1] === "create")).toContain(
      "marion-agent.owner=0123456789abcdef",
    );
    const run = calls.find((args) => args[0] === "run") ?? [];
    expect(run).toContain("--cap-drop=ALL");
    expect(run).not.toContain("--privileged");
    expect(run.join(" ")).toContain("target=/share");
    const runs = calls.filter((args) => args[0] === "run").length;
    const second = await Effect.runPromise(runtime.ensure(AGENT));
    expect(second.started).toBe(false);
    expect(calls.filter((args) => args[0] === "run").length).toBe(runs);
  });

  it("returns a screenshot with the screen size", async () => {
    const { cli } = freshDocker();
    const shot = await Effect.runPromise(runtimeFor(cli).screenshot(AGENT));
    expect(new TextDecoder().decode(shot.jpeg)).toBe("JPEG");
    expect([shot.width, shot.height]).toEqual([1280, 800]);
  });

  it("starts a stopped container instead of making a new one", async () => {
    let running = false;
    const { cli, calls } = fakeCli((args) => {
      if (args[0] === "container") return out(running ? "true" : "false");
      if (args[0] === "start") running = true;
      return {};
    });
    await Effect.runPromise(runtimeFor(cli).ensure(AGENT));
    expect(calls.some((args) => args[0] === "start" && args[1] === NAME)).toBe(true);
    expect(calls.some((args) => args[0] === "run")).toBe(false);
  });

  it("does not start at the memory limit, but keeps a running computer in use", async () => {
    const { cli, calls } = freshDocker();
    let free = false;
    const runtime = makeDockerRuntime({
      cli,
      image: "marion-agent-desktop:1",
      owner: "0123456789abcdef",
      shareFolder: () => Effect.succeed(null),
      mayStart: () => free,
    });
    const held = await Effect.runPromise(Effect.result(runtime.ensure(AGENT)));
    expect(Result.isFailure(held) && held.failure.code).toBe("memory-high");
    expect(calls.some((args) => args[0] === "run" || args[0] === "start")).toBe(false);
    free = true;
    expect((await Effect.runPromise(runtime.ensure(AGENT))).started).toBe(true);
    free = false;
    expect((await Effect.runPromise(runtime.ensure(AGENT))).started).toBe(false);
  });

  it("asks for the image when it is not on this computer", async () => {
    const { cli, calls } = fakeCli((args) => {
      if (args[0] === "container") return { exitCode: 1, stderr: "No such container" };
      if (args[0] === "image") return { exitCode: 1, stderr: "No such image" };
      return {};
    });
    const result = await Effect.runPromise(Effect.result(runtimeFor(cli).ensure(AGENT)));
    expect(Result.isFailure(result) && result.failure.code).toBe("image-missing");
    expect(calls.some((args) => args[0] === "run")).toBe(false);
  });

  it("tells a stopped engine from a missing CLI", async () => {
    const down = fakeCli(() => ({ exitCode: 1, stderr: ENGINE_DOWN }));
    const missing = fakeCli(() => "missing");
    const downResult = await Effect.runPromise(Effect.result(runtimeFor(down.cli).ensure(AGENT)));
    const missingResult = await Effect.runPromise(Effect.result(runtimeFor(missing.cli).ensure(AGENT)));
    expect(Result.isFailure(downResult) && downResult.failure.code).toBe("docker-down");
    expect(Result.isFailure(missingResult) && missingResult.failure.code).toBe("docker-missing");
    expect(await Effect.runPromise(runtimeFor(down.cli).docker())).toBe("not-running");
    expect(await Effect.runPromise(runtimeFor(missing.cli).docker())).toBe("missing");
  });

  it("refuses an agent id that is not a safe name, without a Docker call", async () => {
    const { cli, calls } = freshDocker();
    const result = await Effect.runPromise(Effect.result(runtimeFor(cli).ensure("../x")));
    expect(Result.isFailure(result) && result.failure.code).toBe("invalid-input");
    expect(calls).toEqual([]);
  });

  it("hibernates with docker stop and a grace time", async () => {
    const { cli, calls } = fakeCli((args) => (args[0] === "container" ? out("true") : {}));
    await Effect.runPromise(runtimeFor(cli).hibernate(AGENT));
    expect(calls.at(-1)).toEqual(["stop", "--time", "5", NAME]);
  });

  it("keeps the volume unless removal asks for it", async () => {
    const keep = fakeCli(() => ({}));
    await Effect.runPromise(runtimeFor(keep.cli).remove(AGENT, { volume: false }));
    expect(keep.calls).toEqual([
      ["rm", "--force", NAME],
      ["network", "rm", NAME],
    ]);
    const drop = fakeCli(() => ({ exitCode: 1, stderr: "Error: No such container" }));
    await Effect.runPromise(runtimeFor(drop.cli).remove(AGENT, { volume: true }));
    expect(drop.calls.at(-1)).toEqual(["volume", "rm", NAME]);
  });

  it("stops every labeled computer on quit", async () => {
    const { cli, calls } = fakeCli((args) => (args[0] === "ps" ? out("agent-1\nagent-2\n\n") : {}));
    await Effect.runPromise(runtimeFor(cli).stopAll());
    expect(calls[0]).toContain("label=marion-agent.computer=1");
    expect(calls.at(-1)).toEqual(["stop", "--time", "5", computerName("agent-1"), computerName("agent-2")]);
  });

  it("clamps the shell timeout and keeps the output tail", async () => {
    const { cli, calls } = fakeCli((args) => {
      if (args[0] === "container") return out("true");
      if (args.includes("timeout")) return { exitCode: 124, ...out("x".repeat(25_000)) };
      return {};
    });
    const result = await Effect.runPromise(
      runtimeFor(cli).shell(AGENT, { command: "sleep 999", timeoutSeconds: 999, background: false }),
    );
    expect(calls.at(-1)).toContain("290s");
    expect(result.kind === "finished" && [result.exitCode, result.timedOut, result.output.length]).toEqual([
      124,
      true,
      20_000,
    ]);
  });
});

describe("dockerEnvironment", () => {
  it("passes only Docker settings to the CLI, never keys of this computer", () => {
    const env = dockerEnvironment(
      {
        PATH: "/usr/bin",
        HOME: "/Users/me",
        DOCKER_CONTEXT: "colima",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        OPENAI_API_KEY: "sk-secret",
        GITHUB_TOKEN: "ghp_secret",
      },
      "/Users/me",
    );
    expect(Object.keys(env).sort()).toEqual(["DOCKER_CONTEXT", "HOME", "PATH"]);
    expect(env.PATH).toContain("/opt/homebrew/bin");
    expect(JSON.stringify(env)).not.toContain("secret");
  });
});

describe("computer volumes", () => {
  it("reads the owner mark of each disk and skips names that do not match the agent", () => {
    expect(
      parseComputerVolumes(
        [
          `${NAME}\t${AGENT}\t0123456789abcdef`,
          `marion-agent-old\told\t`,
          `someone-else\t${AGENT}\t0123456789abcdef`,
          `marion-agent-x\tx\tnot-an-owner`,
        ].join("\n"),
      ),
    ).toEqual([
      { name: NAME, agentId: AGENT, owner: "0123456789abcdef" },
      { name: "marion-agent-old", agentId: "old", owner: null },
      { name: "marion-agent-x", agentId: "x", owner: null },
    ]);
  });

  it("reads the creation time of each disk", () => {
    expect(parseVolumeCreatedAt(`${NAME}\t2026-12-01T10:00:00Z\nbad\tnot a date`)).toEqual(
      new Map([[NAME, Date.parse("2026-12-01T10:00:00Z")]]),
    );
  });
});
