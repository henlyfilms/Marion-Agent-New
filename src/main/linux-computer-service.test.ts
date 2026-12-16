import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { computerName, IDLE_HIBERNATE_MS } from "../backend/linux-computer/computer-rules";
import { type DockerCli, DockerCliMissing } from "../backend/linux-computer/docker-cli";
import { type FakeComputerRuntime, makeFakeComputerRuntime } from "../backend/linux-computer/fake-computer-runtime";
import {
  decodeLinuxComputersFile,
  LINUX_COMPUTER_VIEWER_WINDOW_MS,
  LinuxComputerService,
  linuxComputersStore,
  shareFolderFor,
} from "./linux-computer-service";

const AGENT = "agent-1";
const CLICK = { kind: "click", x: 1, y: 2, button: "left", double: false } as const;

let folder: string;
let now: number;
let runtime: FakeComputerRuntime;
let agents: { id: string; workspacePath: string }[];

const OWNER = "0123456789abcdef";
const OTHER_OWNER = "fedcba9876543210";
const CREATED = "2026-12-01T10:00:00Z";

const noCli: DockerCli = { run: () => Effect.fail(new DockerCliMissing()) };

const encoded = (text: string) => ({
  exitCode: 0,
  stdout: new TextEncoder().encode(text),
  stderr: "",
  timedOut: false,
});

function volumeCli(foreign: readonly string[] = [], foreignOwner = OTHER_OWNER): DockerCli {
  return {
    run: (args) =>
      Effect.sync(() => {
        if (args[0] === "volume" && args[1] === "ls") {
          const own = [...runtime.volumes].map((agentId) => `${computerName(agentId)}\t${agentId}\t${OWNER}`);
          const other = foreign.map((agentId) => `${computerName(agentId)}\t${agentId}\t${foreignOwner}`);
          return encoded([...own, ...other].join("\n"));
        }
        if (args[0] === "volume" && args[1] === "inspect")
          return encoded(
            args
              .slice(4)
              .map((name) => `${name}\t${CREATED}`)
              .join("\n"),
          );
        return encoded("");
      }),
  };
}

async function service(cli: DockerCli = noCli, claimsUnmarkedDisks = true) {
  const settings = linuxComputersStore(join(folder, "computers.json"));
  await Effect.runPromise(settings.load());
  return new LinuxComputerService({
    settings,
    owner: OWNER,
    claimsUnmarkedDisks,
    runtime,
    cli,
    image: "marion-agent-desktop:1",
    imageSource: folder,
    agents: () => agents,
    changed: () => undefined,
    now: () => now,
  });
}

const failed = async (effect: Effect.Effect<unknown, unknown>) =>
  Result.isFailure(await Effect.runPromise(Effect.result(effect)));

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "linux-computer-"));
  now = 1_000_000;
  runtime = makeFakeComputerRuntime();
  agents = [{ id: AGENT, workspacePath: join(folder, "agent") }];
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe("LinuxComputerService", () => {
  it("keeps the computer off until the owner turns it on, and saves the choice", async () => {
    const computers = await service();
    expect(computers.toolsHost.enabled(AGENT)).toBe(false);
    expect(await failed(computers.wake(AGENT))).toBe(true);
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    expect(computers.toolsHost.enabled(AGENT)).toBe(true);
    expect((await service()).settings(AGENT)).toEqual({ enabled: true, alwaysOn: false });
  });

  it("lets the owner control the computer only while the live view shows it", async () => {
    const computers = await service();
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    await Effect.runPromise(computers.wake(AGENT));
    expect(await failed(computers.control(AGENT, CLICK))).toBe(true);
    expect(await Effect.runPromise(computers.frame(AGENT))).not.toBeNull();
    expect(await failed(computers.control(AGENT, CLICK))).toBe(false);
    now += LINUX_COMPUTER_VIEWER_WINDOW_MS + 1;
    expect(await failed(computers.control(AGENT, CLICK))).toBe(true);
    expect(runtime.calls.filter((entry) => entry.operation === "click")).toHaveLength(1);
  });

  it("gives no frame and does not start a sleeping computer for the viewer", async () => {
    const computers = await service();
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    expect(await Effect.runPromise(computers.frame(AGENT))).toBeNull();
    expect(runtime.calls).toEqual([]);
  });

  it("stops the computer when the owner turns it off", async () => {
    const computers = await service();
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    await Effect.runPromise(computers.wake(AGENT));
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: false }));
    expect(runtime.states.get(AGENT)).toBe("stopped");
  });

  it("hibernates after 20 minutes without tool use unless always on", async () => {
    agents.push({ id: "agent-2", workspacePath: join(folder, "two") });
    const computers = await service();
    for (const agentId of [AGENT, "agent-2"]) {
      await Effect.runPromise(computers.setSettings({ agentId, enabled: true }));
      await Effect.runPromise(computers.wake(agentId));
    }
    await Effect.runPromise(computers.setSettings({ agentId: "agent-2", alwaysOn: true }));
    now += IDLE_HIBERNATE_MS - 1;
    expect(await Effect.runPromise(computers.sweep())).toEqual([]);
    now += 1;
    expect(await Effect.runPromise(computers.sweep())).toEqual([AGENT]);
    expect(runtime.states.get(AGENT)).toBe("stopped");
    expect(runtime.states.get("agent-2")).toBe("running");
  });

  it("does not hibernate during a long tool call", async () => {
    const computers = await service();
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    await Effect.runPromise(computers.wake(AGENT));
    computers.toolsHost.begin(AGENT);
    now += 2 * IDLE_HIBERNATE_MS;
    expect(await Effect.runPromise(computers.sweep())).toEqual([]);
    computers.toolsHost.end(AGENT);
    now += IDLE_HIBERNATE_MS;
    expect(await Effect.runPromise(computers.sweep())).toEqual([AGENT]);
  });

  it("removes a deleted agent's container but keeps its disk until the owner deletes it", async () => {
    const computers = await service(volumeCli());
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    await Effect.runPromise(computers.wake(AGENT));
    expect(await failed(computers.removeLeftover(AGENT))).toBe(true);
    now = Date.parse("2026-12-10T09:00:00Z");
    agents = [];
    await Effect.runPromise(computers.agentDeleted(AGENT, "Chief"));
    expect(runtime.calls.at(-1)).toEqual({ agentId: AGENT, operation: "remove", detail: "keep-volume" });
    expect(runtime.volumes.has(AGENT)).toBe(true);
    expect((await Effect.runPromise(computers.overview())).leftovers).toEqual([
      {
        agentId: AGENT,
        volume: computerName(AGENT),
        agentName: "Chief",
        deletedAt: now,
        createdAt: Date.parse(CREATED),
      },
    ]);
    await Effect.runPromise(computers.removeLeftover(AGENT));
    expect(runtime.volumes.has(AGENT)).toBe(false);
    expect((await service(volumeCli())).settings(AGENT)).toEqual({ enabled: false, alwaysOn: false });
  });

  it("offers a disk without an owner mark only in the installed app", async () => {
    const development = await service(volumeCli(["agent-unmarked"], ""), false);
    expect((await Effect.runPromise(development.overview())).leftovers).toEqual([]);
    expect(await failed(development.removeLeftover("agent-unmarked"))).toBe(true);
    expect(runtime.calls.filter((entry) => entry.operation === "remove")).toEqual([]);

    const installed = await service(volumeCli(["agent-unmarked"], ""), true);
    expect((await Effect.runPromise(installed.overview())).leftovers.map((disk) => disk.agentId)).toEqual([
      "agent-unmarked",
    ]);
  });

  it("never calls the disk of an agent of another Marion Agent copy deleted", async () => {
    const computers = await service(volumeCli(["agent-of-live-copy"]));
    const overview = await Effect.runPromise(computers.overview());
    expect(overview.leftovers).toEqual([]);
    expect(await failed(computers.removeLeftover("agent-of-live-copy"))).toBe(true);
    expect(runtime.calls.filter((entry) => entry.operation === "remove")).toEqual([]);
  });

  it("builds the image with a Docker CLI that has no BuildKit component", async () => {
    await writeFile(join(folder, "Dockerfile"), "FROM scratch\n");
    const classicOptions = ["--pull", "--no-cache", "--tag"];
    const builds: (readonly string[])[] = [];
    const computers = await service({
      run: (args) =>
        Effect.sync(() => {
          if (args[0] !== "build") return encoded("");
          builds.push(args);
          const unknown = args.find((arg) => arg.startsWith("--") && !classicOptions.includes(arg));
          return unknown ? { ...encoded(""), exitCode: 125, stderr: `unknown flag: ${unknown}` } : encoded("");
        }),
    });
    await Effect.runPromise(computers.buildImage());
    await expect.poll(async () => (await Effect.runPromise(computers.overview())).image).not.toBe("building");
    const overview = await Effect.runPromise(computers.overview());
    expect(overview.error).toBeNull();
    expect(overview.image).toBe("ready");
    expect(builds).toEqual([["build", "--pull", "--tag", "marion-agent-desktop:1", folder]]);
  });

  it("stops every running computer on quit", async () => {
    const computers = await service();
    await Effect.runPromise(computers.setSettings({ agentId: AGENT, enabled: true }));
    await Effect.runPromise(computers.wake(AGENT));
    await computers.dispose();
    expect(runtime.states.get(AGENT)).toBe("stopped");
  });

  it("puts the share folder inside the agent workspace only", () => {
    expect(shareFolderFor("/Users/me/Agents/A")).toBe("/Users/me/Agents/A/Linux computer share");
    expect(shareFolderFor("relative/A")).toBeNull();
    expect(shareFolderFor('/Users/me/"A"')).toBeNull();
  });

  it("reads only safe agent ids and booleans from the settings file", () => {
    expect(
      decodeLinuxComputersFile({
        version: 1,
        agents: { "agent-1": { enabled: true, alwaysOn: "yes" }, "../x": { enabled: true } },
      }),
    ).toEqual({ agents: { "agent-1": { enabled: true, alwaysOn: false } }, deleted: {} });
    expect(
      decodeLinuxComputersFile({
        version: 1,
        agents: {},
        deleted: { "agent-2": { name: "Chief", deletedAt: 5 }, "agent-3": { name: 7, deletedAt: 5 } },
      }),
    ).toEqual({ agents: {}, deleted: { "agent-2": { name: "Chief", deletedAt: 5 } } });
    expect(decodeLinuxComputersFile({ version: 2, agents: {} })).toBeNull();
  });
});
