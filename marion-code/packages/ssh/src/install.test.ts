// @effect-diagnostics nodeBuiltinImport:off - Runs the generated check in a real Node process.
import * as NodeChildProcess from "node:child_process";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { remoteHostArch, SshUnsupportedHostError } from "./install.ts";
import { buildRemoteLaunchScript, buildRemoteNodeEnvScript } from "./tunnel.ts";

const linux = {
  system: "Linux",
  processor: "x86_64",
  musl: false,
  node: "v24.10.0",
  tools: true,
  service: true,
  installed: false,
};

const engineCheck = (range: string) => {
  const script = buildRemoteNodeEnvScript({ nodeEngineRange: range });
  const source = /<<'NODE'\n([\s\S]*?)\nNODE/u.exec(script)?.[1] ?? "";
  return NodeChildProcess.spawnSync(process.execPath, ["-", range], { input: source }).status;
};

describe("remote server install", () => {
  it.effect("picks the packages of the processor", () =>
    Effect.gen(function* () {
      assert.equal(yield* remoteHostArch(linux, ">=24"), "x64");
      assert.equal(yield* remoteHostArch({ ...linux, processor: "aarch64" }, ">=24"), "arm64");
    }),
  );

  it.effect("names what stops a computer from running the server", () =>
    Effect.gen(function* () {
      const cases = [
        [{ system: "Darwin" }, "system"],
        [{ processor: "riscv64" }, "processor"],
        [{ musl: true }, "libc"],
        [{ tools: false }, "tools"],
        [{ node: "" }, "node"],
        [{ service: false }, "service"],
      ] as const;
      for (const [change, problem] of cases) {
        const error = yield* Effect.flip(remoteHostArch({ ...linux, ...change }, ">=24"));
        assert.instanceOf(error, SshUnsupportedHostError);
        assert.equal(error.problem, problem);
      }
    }),
  );

  it("checks the Node version without the name of a bundled function", () => {
    assert.equal(engineCheck(">=1"), 0);
    assert.equal(engineCheck(">=999"), 1);
    const script = buildRemoteNodeEnvScript({ nodeEngineRange: ">=1" });
    assert.notMatch(script, /if \(!satisfiesSemverRange\(/u);
  });

  it("keeps every path of a server inside its own home folder", () => {
    const runner = { nodeScriptPath: "/srv/bin.mjs" };
    const own = buildRemoteLaunchScript({ ...runner, homeDirectory: ".marion-server" });
    assert.include(own, "$HOME/.marion-server");
    assert.notInclude(own, "/.t3/");
    assert.include(buildRemoteLaunchScript(runner), "$HOME/.t3");
    assert.throws(() => buildRemoteLaunchScript({ ...runner, homeDirectory: "../other" }));
  });
});
