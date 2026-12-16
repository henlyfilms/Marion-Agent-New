import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LINUX_COMPUTER_IMAGE } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { handleLinuxComputerTool } from "../src/backend/agent/linux-computer-tools";
import { spawnDockerCli } from "../src/backend/linux-computer/docker-cli";
import { dockerImageReady, makeDockerRuntime } from "../src/backend/linux-computer/docker-runtime";
import type { DynamicToolCallParams, DynamicToolResult } from "../src/backend/protocol";
import { LinuxComputerService, linuxComputerOwner, linuxComputersStore } from "../src/main/linux-computer-service";

const OUT = resolve(import.meta.dirname, "../.marion-build/linux-computer-e2e");
const IMAGE_SOURCE = resolve(import.meta.dirname, "../desktop");
const BUILD_TIMEOUT_MS = 30 * 60_000;
const build = process.argv.includes("--build");

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; skipped: string | null; steps: Step[] } = { passed: false, skipped: null, steps: [] };

function save(): void {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}

function skip(reason: string): never {
  report.skipped = reason;
  save();
  process.stdout.write(`linux-computer-e2e skipped: ${reason}\n`);
  process.exit(0);
}

async function step<A>(name: string, work: () => Promise<A>): Promise<A> {
  try {
    const result = await work();
    report.steps.push({ name, passed: true, detail: result });
    return result;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function textOf(result: DynamicToolResult): string {
  return result.contentItems.flatMap((item) => (item.type === "inputText" ? [item.text] : [])).join("\n");
}

function imageOf(result: DynamicToolResult): Buffer {
  const image = result.contentItems.find((item) => item.type === "inputImage");
  assert.ok(image && image.type === "inputImage", "The tool returned no screenshot.");
  const prefix = "data:image/jpeg;base64,";
  assert.ok(image.imageUrl.startsWith(prefix));
  return Buffer.from(image.imageUrl.slice(prefix.length), "base64");
}

const cli = spawnDockerCli();
const agentId = `e2e-${randomBytes(4).toString("hex")}`;
const sharedWithDocker = process.platform === "darwin" ? join(homedir(), "Library", "Caches") : tmpdir();
const root = await mkdtemp(join(sharedWithDocker, "marion-linux-computer-e2e-"));
const owner = linuxComputerOwner(root);
const runtime = makeDockerRuntime({
  cli,
  image: LINUX_COMPUTER_IMAGE,
  owner,
  shareFolder: (id) => computers.shareFolder(id),
  startWaitMs: 90_000,
});
const settings = linuxComputersStore(join(root, "computers.json"));
const computers: LinuxComputerService = new LinuxComputerService({
  settings,
  owner,
  claimsUnmarkedDisks: false,
  runtime,
  cli,
  image: LINUX_COMPUTER_IMAGE,
  imageSource: IMAGE_SOURCE,
  agents: () => [{ id: agentId, workspacePath: join(root, "agent") }],
  changed: () => undefined,
});

const docker = await Effect.runPromise(runtime.docker());
report.steps.push({ name: "docker", passed: docker === "found", detail: docker });
if (docker === "missing") skip("The docker CLI is not installed. Install Docker Desktop or Colima.");
if (docker === "not-running") skip("Docker is not running. Start Docker Desktop or run colima start.");

if (!(await Effect.runPromise(dockerImageReady(cli, LINUX_COMPUTER_IMAGE)))) {
  if (!build) skip(`The image ${LINUX_COMPUTER_IMAGE} is missing. Run again with --build to build it from desktop/.`);
  await step("build image", async () => {
    const result = await Effect.runPromise(
      cli.run(["build", "--tag", LINUX_COMPUTER_IMAGE, IMAGE_SOURCE], {
        timeoutMs: BUILD_TIMEOUT_MS,
        onOutput: (text) => process.stdout.write(text),
      }),
    );
    assert.equal(result.exitCode, 0, result.stderr.slice(-2000));
    return { exitCode: result.exitCode };
  });
}

const tool = (name: string, args: DynamicToolCallParams["arguments"] = {}) =>
  Effect.runPromise(
    handleLinuxComputerTool(
      { threadId: "e2e", turnId: "e2e", callId: name, namespace: "marion", tool: name, arguments: args },
      computers.toolsHost,
      { agentId, approve: () => Effect.succeed("decline"), redact: (text) => text },
    ),
  );

try {
  await Effect.runPromise(settings.load());
  await step("turn on", () => Effect.runPromise(computers.setSettings({ agentId, enabled: true })));
  await step("shell echo ok", async () => {
    const result = await tool("computer_shell", { command: "echo ok && id -un && test ! -S /var/run/docker.sock" });
    assert.equal(result.success, true, textOf(result));
    const payload = JSON.parse(textOf(result));
    assert.equal(payload.exit_code, 0, payload.output);
    assert.match(payload.output, /^ok\nmarion\n/u);
    return payload;
  });
  await step("push needs the owner", async () => {
    const result = await tool("computer_shell", { command: "git push origin main" });
    assert.equal(result.success, false);
    return textOf(result);
  });
  await step("screenshot", async () => {
    const result = await tool("computer_screenshot");
    assert.equal(result.success, true, textOf(result));
    const jpeg = imageOf(result);
    assert.ok(jpeg.length > 1000, "The screenshot is too small.");
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "screen.jpg"), jpeg);
    return { bytes: jpeg.length, caption: textOf(result) };
  });
  await step("share folder", async () => {
    const command =
      process.platform === "darwin" ? "echo shared > /share/hello.txt && ls /share" : "test -d /share && ls -ld /share";
    const result = await tool("computer_shell", { command });
    const payload = JSON.parse(textOf(result));
    assert.equal(payload.exit_code, 0, payload.output);
    return payload;
  });
  await step("hibernate", async () => {
    const view = await Effect.runPromise(computers.hibernate(agentId));
    assert.equal(view.state, "stopped");
    return view;
  });
  await step("wake on next tool call", async () => {
    const result = await tool("computer_shell", { command: "cat /workspace/.keep 2>/dev/null; echo again" });
    const payload = JSON.parse(textOf(result));
    assert.match(payload.output, /again/u);
    return payload;
  });
  await step("stop on quit", async () => {
    await computers.dispose();
    const running = await Effect.runPromise(runtime.running());
    assert.ok(!running.includes(agentId));
    return { running };
  });
  report.passed = report.steps.every((entry) => entry.passed);
} finally {
  await Effect.runPromise(Effect.result(runtime.remove(agentId, { volume: true })));
  await rm(root, { recursive: true, force: true });
  save();
}

process.stdout.write(`linux-computer-e2e ${report.passed ? "passed" : "failed"}: ${join(OUT, "report.json")}\n`);
process.exit(report.passed ? 0 : 1);
