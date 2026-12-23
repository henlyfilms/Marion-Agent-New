// @effect-diagnostics nodeBuiltinImport:off
import { afterAll, assert, it } from "vitest";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { REMOTE_PAIRING_COMMAND } from "./tunnel.ts";

const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "mc-pairing-"));
afterAll(() => NodeFS.rmSync(folder, { recursive: true, force: true }));

/** Runs the command against a server program made of `script`. */
const pair = (script: string) => {
  const runner = NodePath.join(folder, "runner.sh");
  NodeFS.writeFileSync(runner, `#!/bin/sh\n${script}\n`, { mode: 0o700 });
  const result = NodeChildProcess.spawnSync("sh", ["-s"], {
    env: {
      PATH: process.env.PATH,
      STATE_DIR: folder,
      RUNNER_FILE: runner,
      PAIRING_BASE_DIR: "/a folder",
    },
    input: `set -eu\n${REMOTE_PAIRING_COMMAND}\n`,
    encoding: "utf8",
  });
  assert.deepEqual(NodeFS.readdirSync(folder), ["runner.sh"]);
  return { status: result.status, out: result.stdout, errors: result.stderr };
};

it("asks for the code of the computer that manages the server", () => {
  assert.deepEqual(pair('echo note >&2; echo "$*"'), {
    status: 0,
    out: "auth pairing create --ssh-owner --base-dir /a folder --json\n",
    errors: "",
  });
});

it("gets a usual code, without the help text, from a server that does not know the flag", () => {
  const older = `case "$*" in
*--ssh-owner*) echo "USAGE"; echo "  Unrecognized flag: --ssh-owner in command t3" >&2; exit 1 ;;
esac
echo "$*"`;
  assert.deepEqual(pair(older), {
    status: 0,
    out: "auth pairing create --base-dir /a folder --json\n",
    errors: "",
  });
});

it("fails with the reason, and does not ask again with fewer rights", () => {
  assert.deepEqual(pair('echo "database is locked" >&2; exit 7'), {
    status: 1,
    out: "",
    errors: "database is locked\n",
  });
});
