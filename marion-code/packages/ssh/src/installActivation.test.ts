// @effect-diagnostics nodeBuiltinImport:off - Runs the real script against stand-in servers.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";

import { activateScript, type RemoteServerBundle } from "./install.ts";

/** Starts what the unit file names, as the real service manager does. */
const SYSTEMCTL = `#!/bin/sh
shift
STATE="$HOME/service"
echo "$*" >>"$HOME/systemctl.log"
stop() { if [ -f "$STATE" ]; then kill "$(cat "$STATE")" 2>/dev/null; rm -f "$STATE"; fi; }
start() {
  COMMAND="$(sed -n 's/^ExecStart=//p' "$HOME/.config/systemd/user/marion-server.service" | sed "s#%h#$HOME#g")"
  eval "exec $COMMAND" >/dev/null 2>&1 9>&- </dev/null &
  echo $! >"$STATE"
}
case "$1" in
  is-active) [ -f "$STATE" ] && kill -0 "$(cat "$STATE")" 2>/dev/null ;;
  is-failed) [ -f "$STATE" ] && ! kill -0 "$(cat "$STATE")" 2>/dev/null ;;
  stop) stop ;;
  start) start ;;
  restart) stop; start ;;
esac
`;
const MOVE = `#!/bin/sh
if [ -f "$HOME/power-cut" ] && [ "$1" = "$HOME/.marion-server/$(cat "$HOME/power-cut")/statev2.sqlite" ]; then
  rm "$HOME/power-cut"
  kill -9 $PPID
  exit 1
fi
if [ "$1" = -Tf ]; then exec node -e 'require("node:fs").renameSync(process.argv[1],process.argv[2])' "$2" "$3"; fi
exec /bin/mv "$@"
`;
const SLEEP = `#!/bin/sh
if [ "$(cat "$HOME/power-cut" 2>/dev/null)" = starting ]; then
  rm "$HOME/power-cut"
  kill -9 $PPID
  exit 1
fi
exec /bin/sleep "$@"
`;
const LINUX_MOVE = MOVE.replace(/^if \[ "\$1" = -Tf.*\n/m, "");
const SUMS = `#!/bin/sh
exec shasum -a 256 -s -c "$3" "$4"
`;
const serverSource = (name: string, starts: boolean) => `import * as fs from "node:fs";
import * as http from "node:http";
import { DatabaseSync } from "node:sqlite";
if (process.argv.includes("--version")) process.exit(0);
const at = (flag) => process.argv[process.argv.indexOf(flag) + 1];
const data = at("--base-dir") + "/userdata";
fs.mkdirSync(data, { recursive: true });
const db = new DatabaseSync(data + "/statev2.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS opened (name TEXT)");
db.prepare("INSERT INTO opened VALUES (?)").run(${JSON.stringify(name)});
db.close();
if (!${starts}) process.exit(1);
const port = Number(at("--port"));
http.createServer((_, answer) => answer.end("{}")).listen(port, "127.0.0.1", () =>
  fs.writeFileSync(data + "/server-runtime.json", JSON.stringify({ pid: process.pid, port })));
`;

let home = "";
beforeEach(() => {
  home = NodeFs.mkdtempSync(NodePath.join(NodeOs.tmpdir(), "marion-activate-"));
  const tools = NodePath.join(home, "tools");
  NodeFs.mkdirSync(tools);
  const linux = process.platform === "linux";
  for (const [name, source] of [
    ["systemctl", SYSTEMCTL],
    ["loginctl", "#!/bin/sh\necho yes\n"],
    ["journalctl", "#!/bin/sh\n"],
    ["sleep", SLEEP],
    ...(linux
      ? ([["mv", LINUX_MOVE]] as const)
      : ([
          ["mv", MOVE],
          ["sha256sum", SUMS],
        ] as const)),
  ] as const) {
    NodeFs.writeFileSync(NodePath.join(tools, name), source, { mode: 0o755 });
  }
});
afterEach(() => {
  run("systemctl --user stop marion-server.service");
  NodeFs.rmSync(home, { recursive: true, force: true });
});

const environment = () => ({
  HOME: home,
  PATH: `${home}/tools:${NodePath.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
});
const run = (command: string) =>
  NodeChildProcess.spawnSync("sh", ["-c", command], { env: environment(), encoding: "utf8" });

const version = (letter: string, schema: number, builtAt: number, starts = true) => {
  const bundle: RemoteServerBundle = {
    id: letter.repeat(16),
    schema,
    builtAt,
    directory: "",
    packages: { x64: "", arm64: "" },
    nodeEngineRange: ">=1",
  };
  return { bundle, source: serverSource(letter, starts) };
};
type Version = ReturnType<typeof version>;

const copy = ({ bundle, source }: Version, staging: string) => {
  const folder = NodePath.join(home, ".marion-server/versions", staging);
  NodeFs.mkdirSync(NodePath.join(folder, "dist"), { recursive: true });
  NodeFs.writeFileSync(NodePath.join(folder, "dist/bin.mjs"), source);
  const sum = NodeCrypto.createHash("sha256").update(source).digest("hex");
  NodeFs.writeFileSync(NodePath.join(folder, "checksums.txt"), `${sum}  dist/bin.mjs\n`);
  NodeFs.writeFileSync(NodePath.join(folder, "packages.sha256"), `${sum}  dist/bin.mjs\n`);
  return activateScript(bundle, staging, 6);
};

let attempt = 0;
const install = (wanted: Version): Promise<{ readonly state: string; readonly active: string }> => {
  const script = copy(wanted, `.staging-${wanted.bundle.id}-${++attempt}`);
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn("sh", ["-s"], { env: environment() });
    let output = "";
    let errors = "";
    child.stdout.on("data", (text) => (output += text));
    child.stderr.on("data", (text) => (errors += text));
    child.on("close", () =>
      resolve(output === "" ? { state: "error", active: errors } : JSON.parse(output)),
    );
    child.stdin.end(script);
  });
};
const restarts = () =>
  NodeFs.readFileSync(NodePath.join(home, "systemctl.log"), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("restart")).length;
const database = () =>
  new NodeSqlite.DatabaseSync(NodePath.join(home, ".marion-server/userdata/statev2.sqlite"));
const opened = () => {
  const db = database();
  const rows = db.prepare("SELECT name FROM opened").all();
  db.close();
  return rows.map((row) => row["name"]);
};
const active = (state: string, { bundle }: Version) => ({ state, active: bundle.id });
const pick = ({ state, active: id }: { readonly state: string; readonly active: string }) => ({
  state,
  active: id,
});

describe("server activation", () => {
  it("updates, but never puts an older version back", { timeout: 60_000 }, async () => {
    const first = version("a", 10, 100);
    const second = version("b", 11, 200);
    assert.deepEqual(pick(await install(first)), active("ready", first));
    assert.deepEqual(pick(await install(first)), active("ready", first));
    assert.equal(restarts(), 1);
    assert.deepEqual(pick(await install(second)), active("ready", second));
    assert.deepEqual(pick(await install(first)), active("newer", second));
    assert.deepEqual(pick(await install(version("c", 10, 900))), active("newer", second));
    assert.equal(restarts(), 2);
  });

  it("goes back to the version and database that worked", { timeout: 60_000 }, async () => {
    const works = version("a", 10, 100);
    const broken = version("b", 11, 200, false);
    await install(works);
    assert.deepEqual(pick(await install(broken)), active("failed", works));
    assert.deepEqual(opened(), ["a", "a"]);
    const before = restarts();
    assert.deepEqual(pick(await install(broken)), active("failed", works));
    assert.equal(restarts(), before);
    const repaired = version("c", 11, 300);
    assert.deepEqual(pick(await install(repaired)), active("ready", repaired));
  });

  for (const [moment, folder] of [
    ["before the new database is away", "userdata"],
    ["before the old database is back", "before-update"],
  ] as const) {
    it(`finishes the way back after a power cut ${moment}`, { timeout: 60_000 }, async () => {
      const works = version("a", 10, 100);
      const broken = version("b", 11, 200, false);
      await install(works);
      NodeFs.writeFileSync(NodePath.join(home, "power-cut"), folder);
      assert.equal((await install(broken)).state, "error");
      assert.isFalse(NodeFs.existsSync(NodePath.join(home, "power-cut")));
      const switches = NodeFs.readFileSync(NodePath.join(home, "systemctl.log"), "utf8")
        .split("\n")
        .filter((line) => /^(en|dis)able/.test(line));
      assert.match(switches.at(-1) ?? "", /^disable/);
      assert.deepEqual(pick(await install(broken)), active("failed", works));
      assert.deepEqual(opened(), ["a", "a"]);
      const repaired = version("c", 11, 300);
      assert.deepEqual(pick(await install(repaired)), active("ready", repaired));
      assert.deepEqual(opened(), ["a", "a", "c"]);
    });
  }

  for (const starts of [true, false]) {
    const outcome = starts ? "keeps a version that starts" : "goes back from one that does not";
    it(`${outcome} after a power cut at its first start`, { timeout: 60_000 }, async () => {
      const works = version("a", 10, 100);
      const next = version("b", 11, 200, starts);
      await install(works);
      NodeFs.writeFileSync(NodePath.join(home, "power-cut"), "starting");
      assert.equal((await install(next)).state, "error");
      run("systemctl --user stop marion-server.service");
      assert.deepEqual(
        pick(await install(next)),
        starts ? active("ready", next) : active("failed", works),
      );
      assert.deepEqual(opened().slice(0, 2), starts ? ["a", "b"] : ["a", "a"]);
      assert.isFalse(NodeFs.existsSync(NodePath.join(home, ".marion-server/trying")));
    });
  }

  it("leaves a server with a working chat alone", { timeout: 60_000 }, async () => {
    const first = version("a", 10, 100);
    await install(first);
    const db = database();
    db.exec("CREATE TABLE orchestration_v2_projection_runs (status TEXT)");
    db.exec("INSERT INTO orchestration_v2_projection_runs VALUES ('running'), ('queued')");
    const second = version("b", 11, 200);
    assert.deepEqual(pick(await install(second)), active("busy", first));
    assert.equal(restarts(), 1);
    db.exec(
      "UPDATE orchestration_v2_projection_runs SET status = 'failed' WHERE status = 'running'",
    );
    db.close();
    assert.deepEqual(pick(await install(second)), active("ready", second));
  });

  it("refuses a damaged copy and keeps the server", { timeout: 60_000 }, async () => {
    const first = version("a", 10, 100);
    await install(first);
    const next = version("b", 11, 200);
    const script = copy(next, ".staging-damaged");
    NodeFs.appendFileSync(
      NodePath.join(home, ".marion-server/versions/.staging-damaged/dist/bin.mjs"),
      "//",
    );
    const result = NodeChildProcess.spawnSync("sh", ["-s"], { env: environment(), input: script });
    assert.notEqual(result.status, 0);
    assert.isFalse(
      NodeFs.existsSync(NodePath.join(home, ".marion-server/versions/.staging-damaged")),
    );
    assert.equal(
      NodeFs.readlinkSync(NodePath.join(home, ".marion-server/current")),
      `versions/${first.bundle.id}`,
    );
    assert.equal(restarts(), 1);
  });
});
