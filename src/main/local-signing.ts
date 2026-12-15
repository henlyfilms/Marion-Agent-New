import { spawn } from "node:child_process";
import type {
  AppSignatureKind,
  LocalSignerState,
  LocalSigningFailure,
  LocalSigningSetupResult,
  LocalSigningStatus,
  LocalSigningStep,
} from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";

const logger = createMarionLogger("local-signing");

export const LOCAL_SIGNER_NAME = "Marion Agent Local Signer";
const DEVELOPER_ID_PREFIX = "Developer ID Application:";
const STATUS_DEADLINE_MS = 20_000;
export const SETUP_DEADLINE_MS = 5 * 60_000;
const OUTPUT_LIMIT = 64 * 1024;
const STOP_GRACE_MS = 2000;

const TRUST_LINE = "confirm the certificate trust change";
const KEY_ACCESS_LINE = "let codesign use the key";
const DUPLICATE_LINE = "More than one";
const UNSUPPORTED_LINE = "for macOS only";
const TRUST_DECLINED_PATTERNS = [/SecTrustSettingsSetTrustSettings/i, /authorization was cancel/i, /user canceled/i];

export interface CommandOutput {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type RunCommand = (
  command: string,
  args: readonly string[],
  options: { deadlineMs: number; onStdoutLine?: (line: string) => void },
) => Promise<CommandOutput>;

function capped(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length > OUTPUT_LIMIT ? next.slice(next.length - OUTPUT_LIMIT) : next;
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (!isDynamicRecord(error) || error.code !== "ESRCH")
      logger.warn("A signing command could not be stopped.", { signal, cause: toLogValue(error) });
  }
}

export const runCommand: RunCommand = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let pending = "";
    let timedOut = false;
    let settled = false;
    const settle = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve({ code, stdout, stderr, timedOut });
    };
    const deadline = setTimeout(() => {
      timedOut = true;
      signalGroup(child.pid, "SIGTERM");
      setTimeout(() => {
        signalGroup(child.pid, "SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        settle(null);
      }, STOP_GRACE_MS);
    }, options.deadlineMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout = capped(stdout, chunk);
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) options.onStdoutLine?.(line);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = capped(stderr, chunk);
    });
    child.on("error", (error) => {
      stderr = capped(stderr, error.message);
      settle(null);
    });
    child.on("close", (code) => {
      if (pending) options.onStdoutLine?.(pending);
      settle(timedOut ? null : code);
    });
  });

export function parseSignerState(output: string): LocalSignerState {
  const line = output.split("\n").find((entry) => entry.startsWith("state="));
  const value = line?.slice("state=".length).trim();
  if (value === "ready" || value === "untrusted" || value === "missing") return value;
  return "unknown";
}

export function parseCodesignAuthorities(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("Authority="))
    .map((line) => line.slice("Authority=".length).trim());
}

export function signatureKindFromCodesign(output: CommandOutput): AppSignatureKind {
  const text = `${output.stdout}\n${output.stderr}`;
  if (text.includes("code object is not signed at all")) return "unsigned";
  if (output.code !== 0) return "unknown";
  if (text.split("\n").some((line) => line.trim() === "Signature=adhoc")) return "ad-hoc";
  const authorities = parseCodesignAuthorities(text);
  const leaf = authorities[0];
  if (leaf === LOCAL_SIGNER_NAME) return "local-signer";
  if (leaf?.startsWith(DEVELOPER_ID_PREFIX)) return "developer-id";
  return leaf ? "other" : "unknown";
}

export function signingStepFromLine(line: string): LocalSigningStep | null {
  if (line.includes(TRUST_LINE)) return "trusting";
  if (line.includes(KEY_ACCESS_LINE)) return "key-access";
  if (line.startsWith("state=")) return "finishing";
  return null;
}

export function signingFailureFromOutput(output: CommandOutput): LocalSigningFailure | null {
  if (output.code === 0 && parseSignerState(output.stdout) === "ready") return null;
  if (output.timedOut) return "timed-out";
  if (output.stderr.includes(UNSUPPORTED_LINE)) return "unsupported-platform";
  if (output.stderr.includes(DUPLICATE_LINE)) return "duplicate-certificate";
  if (TRUST_DECLINED_PATTERNS.some((pattern) => pattern.test(output.stderr))) return "trust-declined";
  return "failed";
}

export function appBundlePath(executablePath: string): string | null {
  const marker = ".app/Contents/MacOS/";
  const index = executablePath.indexOf(marker);
  return index < 0 ? null : executablePath.slice(0, index + ".app".length);
}

export interface LocalSigningContext {
  platform: NodeJS.Platform;
  scriptPath: string;
  scriptExists: () => boolean;
  executablePath: string;
  run: RunCommand;
}

async function readSignerState(context: LocalSigningContext): Promise<LocalSignerState> {
  if (!context.scriptExists()) return "unknown";
  const output = await context.run("/bin/bash", [context.scriptPath, "status"], { deadlineMs: STATUS_DEADLINE_MS });
  if (output.code !== 0) {
    logger.warn("The local signer state could not be read.", { code: output.code, stderr: output.stderr.trim() });
    return "unknown";
  }
  return parseSignerState(output.stdout);
}

export async function readAppSignature(
  run: RunCommand,
  bundlePath: string | null,
  deadlineMs = STATUS_DEADLINE_MS,
): Promise<AppSignatureKind> {
  if (!bundlePath) return "unknown";
  const output = await run("/usr/bin/codesign", ["-dvv", bundlePath], { deadlineMs });
  return signatureKindFromCodesign(output);
}

export async function readLocalSigningStatus(context: LocalSigningContext): Promise<LocalSigningStatus> {
  if (context.platform !== "darwin") return { signer: "unknown", appSignature: "unknown", canSetUp: false };
  const [signer, appSignature] = await Promise.all([
    readSignerState(context),
    readAppSignature(context.run, appBundlePath(context.executablePath)),
  ]);
  return { signer, appSignature, canSetUp: context.scriptExists() };
}

export async function setUpLocalSigning(
  context: LocalSigningContext,
  onStep: (step: LocalSigningStep) => void,
): Promise<LocalSigningSetupResult> {
  if (context.platform !== "darwin") {
    return { status: await readLocalSigningStatus(context), failure: "unsupported-platform" };
  }
  if (!context.scriptExists()) {
    logger.error("The local signing script is missing.", { scriptPath: context.scriptPath });
    return { status: await readLocalSigningStatus(context), failure: "script-missing" };
  }
  onStep("starting");
  const output = await context.run("/bin/bash", [context.scriptPath, "setup"], {
    deadlineMs: SETUP_DEADLINE_MS,
    onStdoutLine: (line) => {
      const step = signingStepFromLine(line);
      if (step) onStep(step);
    },
  });
  const failure = signingFailureFromOutput(output);
  if (failure) {
    logger.error("The local signing setup failed.", {
      failure,
      code: output.code,
      cause: toLogValue(output.stderr.trim()),
    });
  }
  return { status: await readLocalSigningStatus(context), failure };
}

export interface BundleSignatureReport {
  verified: boolean;
  verifyMessage: string;
  kind: AppSignatureKind;
  requirement: string | null;
  authorities: string[];
}

export function designatedRequirement(output: string): string | null {
  const line = output.split("\n").find((entry) => entry.startsWith("designated => "));
  return line ? line.slice("designated => ".length).trim() : null;
}

export async function describeBundleSignature(run: RunCommand, bundlePath: string): Promise<BundleSignatureReport> {
  const deadlineMs = 10 * 60_000;
  const verify = await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundlePath], { deadlineMs });
  const details = await run("/usr/bin/codesign", ["-dvv", bundlePath], { deadlineMs });
  const requirement = await run("/usr/bin/codesign", ["-d", "-r-", bundlePath], { deadlineMs });
  return {
    verified: verify.code === 0,
    verifyMessage: verify.stderr.trim(),
    kind: signatureKindFromCodesign(details),
    requirement: designatedRequirement(`${requirement.stdout}\n${requirement.stderr}`),
    authorities: parseCodesignAuthorities(`${details.stdout}\n${details.stderr}`),
  };
}
