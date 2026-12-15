import {
  LINUX_COMPUTER_KEYS_LIMIT,
  LINUX_COMPUTER_NAME_PREFIX,
  LINUX_COMPUTER_SHARE_TARGET,
  LINUX_COMPUTER_WORKSPACE,
} from "@marion/contracts/ipc";
import { commandReason, type OwnerApprovalReason } from "../agent/owner-approval-rules";

export const COMPUTER_LIMITS = {
  cpus: "2",
  memory: "2g",
  shm: "256m",
  pids: 384,
  tmp: "256m",
} as const;

export const SHELL_TIMEOUT_SECONDS = { min: 1, max: 290, fallback: 120 } as const;
export const SHELL_OUTPUT_TAIL = 20_000;
const TYPE_CHUNK_LENGTH = 1500;
const SCROLL_AMOUNT = { min: 1, max: 25, fallback: 3 } as const;
export const IDLE_HIBERNATE_MS = 20 * 60_000;
const STOP_GRACE_SECONDS = 5;
export const COMPUTER_LABEL = "marion-agent.computer";
export const COMPUTER_AGENT_LABEL = "marion-agent.agent";
export const COMPUTER_OWNER_LABEL = "marion-agent.owner";
const COMPUTER_USER_HOME = "/home/marion";
const JOBS_FOLDER = `${LINUX_COMPUTER_WORKSPACE}/.jobs`;
const BROWSER_PROFILE = `${LINUX_COMPUTER_WORKSPACE}/profiles/browser`;

const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/u;
const KEY_COMBINATION = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$/u;
const JOB_ID = /^job-[a-z0-9-]+$/u;
const OWNER_ID = /^[a-f0-9]{16}$/u;

export function isComputerOwnerId(owner: string): boolean {
  return OWNER_ID.test(owner);
}

export function isComputerAgentId(agentId: string): boolean {
  return AGENT_ID.test(agentId);
}

export function computerName(agentId: string): string {
  if (!isComputerAgentId(agentId)) throw new Error("Invalid Linux computer agent id.");
  return `${LINUX_COMPUTER_NAME_PREFIX}${agentId}`;
}

export function agentIdOfComputer(name: string): string | null {
  if (!name.startsWith(LINUX_COMPUTER_NAME_PREFIX)) return null;
  const agentId = name.slice(LINUX_COMPUTER_NAME_PREFIX.length);
  return isComputerAgentId(agentId) ? agentId : null;
}

export function isShareFolderPath(path: string): boolean {
  return path.startsWith("/") && !/["\n\r\0]/u.test(path) && !path.split("/").includes("..");
}

export interface ComputerSpec {
  agentId: string;
  image: string;
  shareFolder: string | null;
}

function computerLabels(agentId: string): string[] {
  return ["--label", `${COMPUTER_LABEL}=1`, "--label", `${COMPUTER_AGENT_LABEL}=${agentId}`];
}

export function networkCreateArgs(agentId: string): string[] {
  return ["network", "create", "--driver", "bridge", ...computerLabels(agentId), computerName(agentId)];
}

export function volumeCreateArgs(agentId: string, owner: string): string[] {
  if (!isComputerOwnerId(owner)) throw new Error("Invalid Linux computer owner.");
  return [
    "volume",
    "create",
    ...computerLabels(agentId),
    "--label",
    `${COMPUTER_OWNER_LABEL}=${owner}`,
    computerName(agentId),
  ];
}

export function dockerRunArgs(spec: ComputerSpec): string[] {
  const name = computerName(spec.agentId);
  if (spec.shareFolder !== null && !isShareFolderPath(spec.shareFolder))
    throw new Error("Invalid Linux computer share folder.");
  return [
    "run",
    "--detach",
    "--init",
    "--name",
    name,
    "--hostname",
    "marion-computer",
    "--pull=never",
    "--network",
    name,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    `--pids-limit=${COMPUTER_LIMITS.pids}`,
    `--memory=${COMPUTER_LIMITS.memory}`,
    `--memory-swap=${COMPUTER_LIMITS.memory}`,
    `--cpus=${COMPUTER_LIMITS.cpus}`,
    `--shm-size=${COMPUTER_LIMITS.shm}`,
    "--tmpfs",
    `/tmp:rw,nosuid,nodev,size=${COMPUTER_LIMITS.tmp},mode=1777`,
    "--mount",
    `type=volume,source=${name},target=${LINUX_COMPUTER_WORKSPACE}`,
    ...(spec.shareFolder === null
      ? []
      : ["--mount", `type=bind,"source=${spec.shareFolder}",target=${LINUX_COMPUTER_SHARE_TARGET}`]),
    ...computerLabels(spec.agentId),
    spec.image,
  ];
}

export function execArgs(agentId: string, argv: readonly string[], options: { stdin?: boolean } = {}): string[] {
  return [
    "exec",
    ...(options.stdin ? ["--interactive"] : []),
    "--workdir",
    LINUX_COMPUTER_WORKSPACE,
    computerName(agentId),
    ...argv,
  ];
}

export function stopArgs(names: readonly string[]): string[] {
  return ["stop", "--time", String(STOP_GRACE_SECONDS), ...names];
}

export function shellTimeoutSeconds(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return SHELL_TIMEOUT_SECONDS.fallback;
  return Math.min(SHELL_TIMEOUT_SECONDS.max, Math.max(SHELL_TIMEOUT_SECONDS.min, Math.round(value)));
}

export function scrollAmount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return SCROLL_AMOUNT.fallback;
  return Math.min(SCROLL_AMOUNT.max, Math.max(SCROLL_AMOUNT.min, Math.round(value)));
}

export function shellCommandArgs(command: string, timeoutSeconds: number): string[] {
  return ["timeout", "--kill-after=5s", `${shellTimeoutSeconds(timeoutSeconds)}s`, "bash", "-c", command];
}

export function outputTail(output: string): string {
  return output.length > SHELL_OUTPUT_TAIL ? output.slice(-SHELL_OUTPUT_TAIL) : output;
}

export function typeChunks(text: string, size: number = TYPE_CHUNK_LENGTH): string[] {
  const characters = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < characters.length; index += size)
    chunks.push(characters.slice(index, index + size).join(""));
  return chunks;
}

export function normalizedKeys(keys: string): string | null {
  const trimmed = keys.trim();
  if (trimmed.length === 0 || trimmed.length > LINUX_COMPUTER_KEYS_LIMIT || !KEY_COMBINATION.test(trimmed)) return null;
  return trimmed
    .split("+")
    .map((key) => (key.length === 1 ? key.toLowerCase() : key))
    .join("+");
}

export function browserUrl(value: string): string | null {
  const url = URL.parse(value.trim());
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return null;
  return url.href;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/gu, `'\\''`)}'`;
}

export function openBrowserScript(url: string): string {
  const safe = browserUrl(url);
  if (safe === null) throw new Error("Only http and https addresses open in the Linux computer browser.");
  return [
    `mkdir -p ${BROWSER_PROFILE}`,
    `(setsid nohup chromium --no-sandbox --no-first-run --disable-dev-shm-usage --password-store=basic --user-data-dir=${BROWSER_PROFILE} --start-maximized ${shellQuote(safe)} >/tmp/marion-browser.log 2>&1 < /dev/null &)`,
  ].join(" && ");
}

export function newJobId(now: number, random: () => number = Math.random): string {
  return `job-${now.toString(36)}-${Math.floor(random() * 36 ** 4)
    .toString(36)
    .padStart(4, "0")}`;
}

export interface BackgroundJob {
  job: string;
  log: string;
  exitFile: string;
}

export function backgroundJob(job: string): BackgroundJob {
  if (!JOB_ID.test(job)) throw new Error("Invalid job id.");
  return { job, log: `${JOBS_FOLDER}/${job}.log`, exitFile: `${JOBS_FOLDER}/${job}.exit` };
}

export function backgroundScript(job: string, command: string): string {
  const files = backgroundJob(job);
  const quoted = shellQuote(`trap '' HUP\n${command}`);
  return [
    `mkdir -p ${JOBS_FOLDER} && cd ${LINUX_COMPUTER_WORKSPACE} || exit 1`,
    `( $(command -v setsid || true) bash -c ${quoted} > ${files.log} 2>&1 < /dev/null; echo $? > ${files.exitFile} ) > /dev/null 2>&1 & echo $!`,
  ].join("\n");
}

const CONTAINER_APPROVAL_CONTEXT = {
  cwd: LINUX_COMPUTER_WORKSPACE,
  workspaceRoots: [LINUX_COMPUTER_WORKSPACE, "/tmp", COMPUTER_USER_HOME],
} as const;

export function linuxShellApproval(command: string): OwnerApprovalReason | null {
  return commandReason(command, CONTAINER_APPROVAL_CONTEXT);
}

const DOCKER_ENGINE_DOWN =
  /cannot connect to the docker daemon|is the docker daemon running|docker daemon is not running|failed to connect to the docker api|error during connect:[^\n]*(?:docker|\.sock|pipe)|(?:docker|colima)[^\s]*\.sock[^\n]*(?:no such file|connection refused|connect:)|colima is not running/iu;

export function engineDown(stderr: string): boolean {
  return DOCKER_ENGINE_DOWN.test(stderr);
}

export function missingObject(stderr: string): boolean {
  return /no such (object|container|image|network|volume)|not found/iu.test(stderr);
}
