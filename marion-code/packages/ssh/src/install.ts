import type { DesktopSshEnvironmentTarget } from "@marion-code/contracts";
import { fromLenientJson } from "@marion-code/shared/schemaJson";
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
const ACTIVATE_TIMEOUT_MS = 3 * 60_000;
const BUNDLE_ID = /^[0-9a-f]{16,64}$/u;

export type RemoteServerArch = "x64" | "arm64";

/** The files a server needs, as the app ships them. */
export interface RemoteServerBundle {
  readonly id: string;
  /** Holds `dist`, `package.json` and `checksums.txt`. */
  readonly directory: string;
  readonly packages: Readonly<Record<RemoteServerArch, string>>;
  readonly nodeEngineRange: string;
}

export type RemoteInstallStage = "checking" | "copying" | "starting";

export const RemoteHostProblem = Schema.Literals(["system", "processor", "libc", "node", "tools"]);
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
  installed: Schema.Boolean,
});

const RemoteActivation = Schema.Struct({
  state: Schema.Literals(["ready", "busy"]),
  active: Schema.String,
  service: Schema.Boolean,
  staysOn: Schema.Boolean,
  home: Schema.String,
});

export interface RemoteServerInstallation {
  /** The version that runs. It is the older one while a chat still works on it. */
  readonly activeId: string;
  readonly updateWaits: boolean;
  /** Runs as a service that starts again by itself. */
  readonly service: boolean;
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
INSTALLED=false
[ -f "$HOME/${MARION_SERVER_HOME}/versions/${bundle.id}/.complete" ] && INSTALLED=true
printf '{"system":"%s","processor":"%s","musl":%s,"node":"%s","tools":%s,"installed":%s}\\n' "$(uname -s)" "$(uname -m)" "$MUSL" "$NODE_VERSION" "$TOOLS" "$INSTALLED"
`;

const stagingName = (bundle: RemoteServerBundle) => `.staging-${bundle.id}`;

const unpackCommand = (bundle: RemoteServerBundle, fresh: boolean) => {
  const staging = `"$HOME/${MARION_SERVER_HOME}/versions/${stagingName(bundle)}"`;
  return [
    "sh",
    "-c",
    shellSingleQuote(
      `set -eu; umask 077; ${fresh ? `rm -rf ${staging}; ` : ""}mkdir -p ${staging}; tar -xzf - -C ${staging}`,
    ),
  ];
};

/** Exit 0 when a chat works on this server, or when that cannot be told. */
const BUSY_SCRIPT = `const fs = require("node:fs");
const file = process.argv[2];
if (!fs.existsSync(file)) process.exit(1);
try {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const known = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_projection_runs'").get();
  const row = known && db.prepare("SELECT 1 FROM orchestration_v2_projection_runs WHERE status IN ('preparing', 'starting', 'running') LIMIT 1").get();
  db.close();
  process.exit(row ? 0 : 1);
} catch {
  process.exit(0);
}`;

const activateScript = (bundle: RemoteServerBundle) => `set -eu
umask 077
${buildRemoteNodeEnvScript({ nodeEngineRange: bundle.nodeEngineRange })}
ensure_remote_node_path
ROOT="$HOME/${MARION_SERVER_HOME}"
VERSIONS="$ROOT/versions"
ID="${bundle.id}"
STAGING="$VERSIONS/${stagingName(bundle)}"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_FILE="$UNIT_DIR/${MARION_SERVER_UNIT}"
if [ ! -f "$VERSIONS/$ID/.complete" ]; then
  (cd "$STAGING" && sha256sum --quiet -c checksums.txt packages.sha256) >&2
  node "$STAGING/dist/bin.mjs" --version </dev/null >/dev/null 2>&1 || { printf 'The copied server does not start.\\n' >&2; exit 1; }
  rm -rf "$VERSIONS/$ID"
  mv "$STAGING" "$VERSIONS/$ID"
  : >"$VERSIONS/$ID/.complete"
fi
ACTIVE="$(basename "$(readlink "$ROOT/current" 2>/dev/null || true)")"
SERVICE=false
if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then SERVICE=true; fi
RUNNING=false
if [ "$SERVICE" = true ] && systemctl --user is-active --quiet "${MARION_SERVER_UNIT}"; then RUNNING=true; fi
STATE=ready
if [ "$ACTIVE" != "$ID" ] && [ -n "$ACTIVE" ] && [ -f "$VERSIONS/$ACTIVE/.complete" ] && node - "$ROOT/userdata/statev2.sqlite" <<'NODE'
${BUSY_SCRIPT}
NODE
then
  STATE=busy
elif [ "$ACTIVE" != "$ID" ]; then
  ln -sfn "versions/$ID" "$ROOT/current.next"
  mv -Tf "$ROOT/current.next" "$ROOT/current"
  PREVIOUS="$ACTIVE"
  ACTIVE="$ID"
  RUNNING=false
  for OLD in "$VERSIONS"/*; do
    [ "$OLD" = "$VERSIONS/$ACTIVE" ] || [ "$OLD" = "$VERSIONS/$PREVIOUS" ] || rm -rf "$OLD"
  done
fi
STAYS_ON=false
if [ "$SERVICE" = true ]; then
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
  systemctl --user enable --quiet "${MARION_SERVER_UNIT}" >&2
  if [ "$RUNNING" = false ]; then systemctl --user restart "${MARION_SERVER_UNIT}" >&2; fi
  if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" = yes ] || loginctl enable-linger >/dev/null 2>&1; then
    STAYS_ON=true
  fi
  WAITED=0
  until node -e 'const {pid,port}=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));process.kill(pid,0);fetch("http://127.0.0.1:"+port+"/.well-known/t3/environment").then((r)=>process.exit(r.ok?0:1),()=>process.exit(1))' "$ROOT/userdata/server-runtime.json" >/dev/null 2>&1; do
    WAITED=$((WAITED + 1))
    if [ "$WAITED" -ge 60 ]; then
      printf 'The server did not start.\\n' >&2
      journalctl --user -u "${MARION_SERVER_UNIT}" -n 20 --no-pager >&2 2>/dev/null || true
      exit 1
    fi
    sleep 1
  done
fi
printf '{"state":"%s","active":"%s","service":%s,"staysOn":%s,"home":"%s"}\\n' "$STATE" "$ACTIVE" "$SERVICE" "$STAYS_ON" "$HOME"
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
  if (probe.node === "") return yield* refuse("node", nodeEngineRange);
  return arch;
});

const lastLine = (output: string) => getLastNonEmptyOutputLine(output) ?? "";

/**
 * Puts the server on another computer and starts it as a service. A copy that stops halfway never
 * becomes the active version, and a server with a working chat keeps its version until later.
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
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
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
          remoteCommandArgs: unpackCommand(bundle, true),
          stdin: tar.stdout,
          timeoutMs: UPLOAD_TIMEOUT_MS,
        });
      }),
    );
    yield* run({
      remoteCommandArgs: unpackCommand(bundle, false),
      stdin: fs.stream(bundle.packages[arch]),
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
  }

  yield* stage("starting");
  const activation = yield* run({
    remoteCommandArgs: remoteLoginShellArgs(),
    stdin: activateScript(bundle),
    timeoutMs: ACTIVATE_TIMEOUT_MS,
  }).pipe(
    Effect.flatMap((result) =>
      decodeActivation(lastLine(result.stdout)).pipe(Effect.mapError(unreadable)),
    ),
  );
  return {
    activeId: activation.active,
    updateWaits: activation.state === "busy",
    service: activation.service,
    staysOn: activation.staysOn,
    nodeScriptPath: `${activation.home}/${MARION_SERVER_HOME}/versions/${activation.active}/dist/bin.mjs`,
  };
});
