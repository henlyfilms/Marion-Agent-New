import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { Effect, Schema } from "effect";

export const DOCKER_OUTPUT_LIMIT = 32 * 1024 * 1024;
const STDERR_LIMIT = 8000;

export class DockerCliMissing extends Schema.TaggedError<DockerCliMissing>()("DockerCliMissing", {}) {}

export interface DockerCliResult {
  exitCode: number | null;
  stdout: Uint8Array;
  stderr: string;
  timedOut: boolean;
}

export interface DockerCliOptions {
  timeoutMs: number;
  input?: Uint8Array | undefined;
  onOutput?: ((text: string) => void) | undefined;
}

export interface DockerCli {
  run(args: readonly string[], options: DockerCliOptions): Effect.Effect<DockerCliResult, DockerCliMissing>;
}

const DOCKER_ENV_NAMES = [
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "TMPDIR",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
] as const;

const EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

export function dockerEnvironment(source: NodeJS.ProcessEnv, home: string = homedir()): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of DOCKER_ENV_NAMES) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  const paths = [...(source.PATH ?? "").split(delimiter), join(home, ".docker", "bin"), ...EXTRA_PATHS];
  env.PATH = [...new Set(paths.filter((entry) => entry !== ""))].join(delimiter);
  return env;
}

export function dockerProgram(env: Record<string, string>, exists: (path: string) => boolean = existsSync): string {
  const candidates = [
    ...(env.PATH ?? "").split(delimiter).map((folder) => join(folder, "docker")),
    "/Applications/Docker.app/Contents/Resources/bin/docker",
  ];
  return candidates.find((candidate) => candidate.startsWith("/") && exists(candidate)) ?? "docker";
}

export function spawnDockerCli(source: NodeJS.ProcessEnv = process.env): DockerCli {
  const env = dockerEnvironment(source);
  return {
    run: (args, options) =>
      Effect.callback<DockerCliResult, DockerCliMissing>((resume) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let stderr = "";
        let timedOut = false;
        const child = spawn(dockerProgram(env), [...args], {
          env,
          stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs);
        child.stdout?.on("data", (chunk: Buffer) => {
          options.onOutput?.(chunk.toString("utf8"));
          if (size >= DOCKER_OUTPUT_LIMIT) return;
          chunks.push(chunk);
          size += chunk.length;
        });
        child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
          options.onOutput?.(chunk);
          stderr = (stderr + chunk).slice(-STDERR_LIMIT);
        });
        child.once("error", (error: NodeJS.ErrnoException) => {
          clearTimeout(timer);
          resume(
            error.code === "ENOENT"
              ? Effect.fail(new DockerCliMissing())
              : Effect.succeed({ exitCode: null, stdout: new Uint8Array(), stderr: error.message, timedOut }),
          );
        });
        child.once("close", (exitCode) => {
          clearTimeout(timer);
          resume(Effect.succeed({ exitCode, stdout: Buffer.concat(chunks), stderr, timedOut }));
        });
        if (options.input !== undefined) {
          child.stdin?.on("error", () => undefined);
          child.stdin?.end(options.input);
        }
        return Effect.sync(() => {
          clearTimeout(timer);
          child.kill("SIGKILL");
        });
      }),
  };
}
