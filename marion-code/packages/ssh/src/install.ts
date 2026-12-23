import type { DesktopSshEnvironmentTarget } from "@marion-code/contracts";
import { fromLenientJson } from "@marion-code/shared/schemaJson";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { SshAuthOptions } from "./auth.ts";
import {
  getLastNonEmptyOutputLine,
  runSshCommand,
  shellSingleQuote,
  type RunSshCommandOptions,
} from "./command.ts";
import { SshCommandError, SshInvalidTargetError } from "./errors.ts";
import { buildRemoteNodeEnvScript, remoteLoginShellArgs } from "./tunnel.ts";

export const MARION_SERVER_HOME = ".marion-server";
export const MARION_SERVER_UNIT = "marion-server.service";

const DEFAULT_SERVER_PORT = 23_900;
const UPLOAD_TIMEOUT_MS = 15 * 60_000;
const ACTIVATE_TIMEOUT_MS = 10 * 60_000;
const START_SECONDS = 120;
const BUNDLE_ID = /^[0-9a-f]{16,64}$/u;

export type RemoteServerArch = "x64" | "arm64";

/** The files a server needs, as the app ships them. */
export interface RemoteServerBundle {
  readonly id: string;
  /** The last database change that this version knows. */
  readonly schema: number;
  /** Seconds since 1970. Of two versions with the same database, the later one wins. */
  readonly builtAt: number;
  /** Holds `dist`, `package.json` and `checksums.txt`. */
  readonly directory: string;
  readonly packages: Readonly<Record<RemoteServerArch, string>>;
  readonly nodeEngineRange: string;
}

export type RemoteInstallStage = "checking" | "copying" | "starting";

export const RemoteHostProblem = Schema.Literals([
  "system",
  "processor",
  "libc",
  "node",
  "tools",
  "service",
]);
export type RemoteHostProblem = typeof RemoteHostProblem.Type;

export class SshUnsupportedHostError extends Schema.TaggedError<SshUnsupportedHostError>()(
  "SshUnsupportedHostError",
  { problem: RemoteHostProblem, detail: Schema.String },
) {
  override get message(): string {
    return `This computer cannot run the server (${this.problem}): ${this.detail}`;
  }
}

export class SshInstallError extends Schema.TaggedError<SshInstallError>()("SshInstallError", {
  message: Schema.String,
}) {}

const RemoteProbe = Schema.Struct({
  system: Schema.String,
  processor: Schema.String,
  musl: Schema.Boolean,
  node: Schema.String,
  tools: Schema.Boolean,
  service: Schema.Boolean,
  installed: Schema.Boolean,
});

const RemoteActivation = Schema.Struct({
  state: Schema.Literals(["ready", "busy", "newer", "failed"]),
  active: Schema.String,
  staysOn: Schema.Boolean,
  home: Schema.String,
});

export interface RemoteServerInstallation {
  readonly activeId: string;
  /**
   * `busy`: the older version runs until its chats are done. `newer`: another Mac put a later
   * version there, which stays. `failed`: this version did not start, so the older one is back.
   */
  readonly update: (typeof RemoteActivation.Type)["state"];
  /** Keeps running while nobody is logged in. */
  readonly staysOn: boolean;
  readonly nodeScriptPath: string;
}

const decodeProbe = Schema.decodeEffect(fromLenientJson(RemoteProbe));
const decodeActivation = Schema.decodeEffect(fromLenientJson(RemoteActivation));

const probeScript = (bundle: RemoteServerBundle) => `set -eu
${buildRemoteNodeEnvScript({ nodeEngineRange: bundle.nodeEngineRange })}
NODE_VERSION=""
if ensure_remote_node_path >/dev/null 2>&1; then NODE_VERSION="$(node --version)"; fi
MUSL=false
if ldd --version 2>&1 | grep -qi musl; then MUSL=true; fi
TOOLS=true
for TOOL in tar gzip sha256sum; do command -v "$TOOL" >/dev/null 2>&1 || TOOLS=false; done
SERVICE=false
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then SERVICE=true; fi
INSTALLED=false
[ -f "$HOME/${MARION_SERVER_HOME}/versions/${bundle.id}/.complete" ] && INSTALLED=true
printf '{"system":"%s","processor":"%s","musl":%s,"node":"%s","tools":%s,"service":%s,"installed":%s}\\n' "$(uname -s)" "$(uname -m)" "$MUSL" "$NODE_VERSION" "$TOOLS" "$SERVICE" "$INSTALLED"
`;

/** Copies that a lost connection left behind; each takes about 200 MB. */
const ABANDONED_COPIES = '-maxdepth 1 -name ".staging-*" -mmin +60';

const unpackCommand = (staging: string) => {
  const versions = `"$HOME/${MARION_SERVER_HOME}/versions"`;
  const folder = `${versions}/${staging}`;
  return [
    "sh",
    "-c",
    shellSingleQuote(
      [
        "set -eu",
        "umask 077",
        `mkdir -p ${versions}`,
        `find ${versions} ${ABANDONED_COPIES} -exec rm -rf {} + || true`,
        `mkdir -p ${folder}`,
        `tar -xzf - -C ${folder} || { rm -rf ${folder}; exit 1; }`,
      ].join("; "),
    ),
  ];
};

/** Exit 0 when a chat works on this server, or when that cannot be told. Queued messages are saved and can wait. */
const BUSY_SCRIPT = `const fs = require("node:fs");
const file = process.argv[2];
if (!fs.existsSync(file)) process.exit(1);
try {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const known = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_runs'").get();
  const row = known && db.prepare("SELECT 1 FROM orchestration_v2_projection_runs WHERE status NOT IN ('queued', 'completed', 'failed', 'cancelled', 'interrupted', 'rolled_back') LIMIT 1").get();
  db.close();
  process.exit(row ? 0 : 1);
} catch {
  process.exit(0);
}`;

/**
 * Runs as one function, so that all of it has arrived before its first step, and goes on when the
 * connection ends. Only one runs at a time on that computer. A way back that a power cut stopped goes
 * on at the next run, and until then the service stays off, so it cannot start without its database.
 * A power cut during the first start of a new version leaves `trying`: the next run finishes the test.
 */
export const activateScript = (
  bundle: RemoteServerBundle,
  staging: string,
  startSeconds = START_SECONDS,
) => `set -eu
umask 077
trap '' HUP PIPE
${buildRemoteNodeEnvScript({ nodeEngineRange: bundle.nodeEngineRange })}
ROOT="$HOME/${MARION_SERVER_HOME}"
VERSIONS="$ROOT/versions"
ID="${bundle.id}"
STAGING="$VERSIONS/${staging}"
DATABASE="$ROOT/userdata/statev2.sqlite"
SAVED="$ROOT/before-update"
GOING_BACK="$ROOT/going-back"
TRYING="$ROOT/trying"
RUNTIME="$ROOT/userdata/server-runtime.json"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/${MARION_SERVER_UNIT}"

service() { systemctl --user "$@" "${MARION_SERVER_UNIT}" >&2; }

refuse_copy() {
  rm -rf "$STAGING"
  printf '%s\\n' "$1" >&2
  exit 1
}

carry_database() {
  mkdir -p "$3" || return 1
  for FILE in "$2/statev2.sqlite" "$2/statev2.sqlite-wal" "$2/statev2.sqlite-shm"; do
    if [ -f "$FILE" ]; then $1 "$FILE" "$3/" || return 1; fi
  done
}

use_version() {
  ln -sfn "versions/$1" "$ROOT/current.next"
  mv -Tf "$ROOT/current.next" "$ROOT/current"
  ACTIVE="$1"
}

active_is_newer() {
  read -r SCHEMA BUILT <"$VERSIONS/$ACTIVE/release" 2>/dev/null || return 1
  [ "$SCHEMA" -gt ${bundle.schema} ] || [ "$BUILT" -gt ${bundle.builtAt} ]
}

failed_lately() {
  [ -n "$(find "$VERSIONS/$ID/.failed" -mmin -1440 2>/dev/null)" ]
}

is_busy() {
  node - "$DATABASE" <<'NODE'
${BUSY_SCRIPT}
NODE
}

wait_for_server() {
  WAITED=0
  until node -e 'const {pid,port}=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));process.kill(pid,0);fetch("http://127.0.0.1:"+port+"/.well-known/t3/environment").then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))' "$RUNTIME" >/dev/null 2>&1; do
    WAITED=$((WAITED + 1))
    if [ "$WAITED" -ge ${startSeconds} ] || systemctl --user is-failed --quiet "${MARION_SERVER_UNIT}"; then return 1; fi
    sleep 1
  done
}

port_is_free() {
  node -e 'const s=require("node:net").createServer();s.once("error",()=>process.exit(1));s.listen(Number(process.argv[1]),"127.0.0.1",()=>s.close())' "$(cat "$ROOT/port")" 2>/dev/null
}

write_unit() {
  if [ -f "$ROOT/port" ] && [ "$RUNNING" = false ] && ! port_is_free; then rm -f "$ROOT/port"; fi
  if [ ! -f "$ROOT/port" ]; then
    node -e 'const net=require("node:net");const from=Number(process.argv[1]);const next=(port)=>{const s=net.createServer();s.once("error",()=>port<from+90?next(port+1):process.exit(1));s.listen(port,"127.0.0.1",()=>s.close(()=>console.log(port)))};next(from)' ${DEFAULT_SERVER_PORT} >"$ROOT/port.next"
    mv "$ROOT/port.next" "$ROOT/port"
  fi
  mkdir -p "$UNIT_DIR"
  cat >"$UNIT_FILE.next" <<UNIT
[Unit]
Description=Marion Code server
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=%h
Environment=MARION_CODE_TELEMETRY_ENABLED=false
Environment=MARION_CODE_BACKGROUND_SERVICE=true
Environment=MARION_CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD=false
ExecStart="$(command -v node)" "%h/${MARION_SERVER_HOME}/current/dist/bin.mjs" serve --host 127.0.0.1 --port $(cat "$ROOT/port") --base-dir "%h/${MARION_SERVER_HOME}"
KillMode=mixed
OOMPolicy=continue
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT
  if cmp -s "$UNIT_FILE.next" "$UNIT_FILE" 2>/dev/null; then
    rm -f "$UNIT_FILE.next"
  else
    mv "$UNIT_FILE.next" "$UNIT_FILE"
    systemctl --user daemon-reload
  fi
}

start_again() {
  systemctl --user reset-failed "${MARION_SERVER_UNIT}" >/dev/null 2>&1 || true
  service restart
}

finish_going_back() {
  read -r FAILED BEFORE <"$GOING_BACK" || return 1
  if [ ! -f "$ROOT/failed-update/.complete" ]; then
    carry_database mv "$ROOT/userdata" "$ROOT/failed-update" || return 1
    : >"$ROOT/failed-update/.complete"
    sync
  fi
  carry_database mv "$SAVED" "$ROOT/userdata" || return 1
  if [ -d "$VERSIONS/$FAILED" ]; then : >"$VERSIONS/$FAILED/.failed"; fi
  use_version "$BEFORE"
  sync
  rm -f "$GOING_BACK" "$TRYING"
}

restore_version() {
  service stop || true
  service disable --quiet || return 1
  rm -rf "$ROOT/failed-update"
  echo "$1 $2" >"$GOING_BACK.next"
  sync
  mv "$GOING_BACK.next" "$GOING_BACK"
  sync
  finish_going_back
}

finish_trying() {
  read -r TRIED BEFORE <"$TRYING" || TRIED=""
  if [ -n "$TRIED" ] && [ "$(readlink "$ROOT/current")" = "versions/$TRIED" ] && [ ! -f "$RUNTIME" ] && [ -f "$VERSIONS/$BEFORE/.complete" ]; then
    start_again
    if ! wait_for_server; then restore_version "$TRIED" "$BEFORE" || return 1; fi
  fi
  rm -f "$TRYING"
}

go_back() {
  restore_version "$ID" "$PREVIOUS" || return 1
  STATE=failed
  service enable --quiet
  start_again
  wait_for_server
}

activate() {
  ensure_remote_node_path
  mkdir -p "$VERSIONS"
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$ROOT/install.lock"
    flock -w 240 9 || { printf 'Another installation still runs on this computer.\\n' >&2; exit 1; }
  fi
  if [ ! -f "$VERSIONS/$ID/.complete" ]; then
    (cd "$STAGING" && sha256sum --quiet -c checksums.txt packages.sha256) >&2 || refuse_copy 'The files did not arrive intact.'
    node "$STAGING/dist/bin.mjs" --version </dev/null >/dev/null 2>&1 || refuse_copy 'The copied server does not start.'
    : >"$STAGING/.complete"
    sync
    rm -rf "$VERSIONS/$ID"
    mv "$STAGING" "$VERSIONS/$ID"
  fi
  rm -rf "$STAGING"
  if [ ! -f "$VERSIONS/$ID/release" ]; then echo "${bundle.schema} ${bundle.builtAt}" >"$VERSIONS/$ID/release"; fi
  find "$VERSIONS" ${ABANDONED_COPIES} -exec rm -rf {} + || true

  if [ -f "$GOING_BACK" ]; then
    service stop || true
    finish_going_back || { printf 'The server could not go back to the version before.\\n' >&2; exit 1; }
  fi
  if [ -f "$TRYING" ]; then
    finish_trying || { printf 'The server could not go back to the version before.\\n' >&2; exit 1; }
  fi
  ACTIVE="$(basename "$(readlink "$ROOT/current" 2>/dev/null || true)")"
  if [ -n "$ACTIVE" ] && [ ! -f "$VERSIONS/$ACTIVE/.complete" ]; then ACTIVE=""; fi
  PREVIOUS=""
  RUNNING=false
  if systemctl --user is-active --quiet "${MARION_SERVER_UNIT}"; then RUNNING=true; fi
  STATE=ready
  SWITCHED=false
  if [ "$ACTIVE" != "$ID" ]; then
    if [ -z "$ACTIVE" ]; then
      use_version "$ID"
      RUNNING=false
    elif active_is_newer; then
      STATE=newer
    elif failed_lately; then
      STATE=failed
    elif is_busy; then
      STATE=busy
    else
      if [ "$RUNNING" = true ]; then service stop; fi
      rm -rf "$SAVED"
      carry_database "cp -p" "$ROOT/userdata" "$SAVED" || { rm -rf "$SAVED"; service start; printf 'There is no room for a safety copy.\\n' >&2; exit 1; }
      PREVIOUS="$ACTIVE"
      SWITCHED=true
      RUNNING=false
      rm -f "$RUNTIME"
      echo "$ID $PREVIOUS" >"$TRYING"
      sync
      use_version "$ID"
    fi
  fi

  write_unit
  service enable --quiet
  if [ "$RUNNING" = false ]; then start_again; fi
  STAYS_ON=false
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ] || loginctl enable-linger >/dev/null 2>&1; then
    STAYS_ON=true
  fi
  if ! wait_for_server; then
    journalctl --user -u "${MARION_SERVER_UNIT}" -n 20 --no-pager >&2 2>/dev/null || true
    if [ "$SWITCHED" = false ] || ! go_back; then
      printf 'The server did not start.\\n' >&2
      exit 1
    fi
  fi
  rm -f "$TRYING"
  if [ "$SWITCHED" = true ] && [ "$STATE" = ready ]; then
    rm -f "$VERSIONS/$ID/.failed"
    for OLD in "$VERSIONS"/*; do
      [ "$OLD" = "$VERSIONS/$ID" ] || [ "$OLD" = "$VERSIONS/$PREVIOUS" ] || rm -rf "$OLD"
    done
  fi
  printf '{"state":"%s","active":"%s","staysOn":%s,"home":"%s"}\\n' "$STATE" "$ACTIVE" "$STAYS_ON" "$HOME"
}
activate
`;

const processorArch = (processor: string): RemoteServerArch | null => {
  if (processor === "x86_64" || processor === "amd64") return "x64";
  if (processor === "aarch64" || processor === "arm64") return "arm64";
  return null;
};

export const remoteHostArch = Effect.fn("ssh/install.remoteHostArch")(function* (
  probe: typeof RemoteProbe.Type,
  nodeEngineRange: string,
) {
  const refuse = (problem: RemoteHostProblem, detail: string) =>
    new SshUnsupportedHostError({ problem, detail });
  if (probe.system !== "Linux") return yield* refuse("system", probe.system);
  const arch = processorArch(probe.processor);
  if (arch === null) return yield* refuse("processor", probe.processor);
  if (probe.musl) return yield* refuse("libc", "musl");
  if (!probe.tools) return yield* refuse("tools", "tar, gzip, sha256sum");
  if (!probe.service) return yield* refuse("service", "systemctl --user");
  if (probe.node === "") return yield* refuse("node", nodeEngineRange);
  return arch;
});

const lastLine = (output: string) => getLastNonEmptyOutputLine(output) ?? "";

/**
 * Puts the server on another computer and starts it as a service. A copy that stops halfway never
 * becomes the active version, a server with a working chat keeps its version until later, and a new
 * version that does not start gives way to the one before it, with the database from then.
 */
export const installRemoteServer = Effect.fn("ssh/install.installRemoteServer")(function* (
  target: DesktopSshEnvironmentTarget,
  bundle: RemoteServerBundle,
  options: {
    readonly auth?: SshAuthOptions;
    readonly onStage?: (stage: RemoteInstallStage) => Effect.Effect<void>;
  } = {},
): Effect.fn.Return<
  RemoteServerInstallation,
  SshCommandError | SshInvalidTargetError | SshUnsupportedHostError | SshInstallError,
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path
  | SecureRandom.SecureRandom
> {
  if (!BUNDLE_ID.test(bundle.id)) {
    return yield* new SshInstallError({
      message: "The server files of this app have no valid id.",
    });
  }
  const run = (input: RunSshCommandOptions) => runSshCommand(target, { ...options.auth, ...input });
  const stage = options.onStage ?? (() => Effect.void);
  const unreadable = () =>
    new SshInstallError({ message: "The other computer gave no clear answer." });

  yield* stage("checking");
  const probe = yield* run({
    remoteCommandArgs: remoteLoginShellArgs(),
    stdin: probeScript(bundle),
    timeoutMs: 60_000,
  }).pipe(
    Effect.flatMap((result) =>
      decodeProbe(lastLine(result.stdout)).pipe(Effect.mapError(unreadable)),
    ),
  );
  const arch = yield* remoteHostArch(probe, bundle.nodeEngineRange);

  const random = yield* SecureRandom.SecureRandom;
  const staging = `.staging-${bundle.id}-${(yield* random.uuidV4()).slice(0, 8)}`;
  if (!probe.installed) {
    yield* stage("copying");
    const fs = yield* FileSystem.FileSystem;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const tar = yield* spawner
          .spawn(
            ChildProcess.make(
              "tar",
              [
                "--no-xattrs",
                "-czf",
                "-",
                "-C",
                bundle.directory,
                "dist",
                "package.json",
                "checksums.txt",
              ],
              { env: { COPYFILE_DISABLE: "1" }, extendEnv: true, stdin: "ignore" },
            ),
          )
          .pipe(
            Effect.mapError(
              () => new SshInstallError({ message: "The server files could not be packed." }),
            ),
          );
        yield* run({
          remoteCommandArgs: unpackCommand(staging),
          stdin: tar.stdout,
          timeoutMs: UPLOAD_TIMEOUT_MS,
        });
      }),
    );
    yield* run({
      remoteCommandArgs: unpackCommand(staging),
      stdin: fs.stream(bundle.packages[arch]),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  yield* stage("starting");
  const activation = yield* run({
    remoteCommandArgs: remoteLoginShellArgs(),
    stdin: activateScript(bundle, staging),
    timeoutMs: ACTIVATE_TIMEOUT_MS,
  }).pipe(
    Effect.flatMap((result) =>
      decodeActivation(lastLine(result.stdout)).pipe(Effect.mapError(unreadable)),
    ),
  );
  return {
    activeId: activation.active,
    update: activation.state,
    staysOn: activation.staysOn,
    nodeScriptPath: `${activation.home}/${MARION_SERVER_HOME}/versions/${activation.active}/dist/bin.mjs`,
  };
});
