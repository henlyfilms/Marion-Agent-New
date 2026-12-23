import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { LATEST_SCHEMA_VERSION } from "../../backend/marion-database-schema";
import { realFiles } from "../../backend/real-files";
import {
  activateScript,
  probeScript,
  REMOTE_BINARY,
  type RemoteVersion,
  reuseScript,
  unpackScript,
} from "./remote-script";
import { runSsh, shellCommand } from "./ssh";

const { createReadStream } = realFiles;
const { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } = realFiles.promises;

const logger = createMarionLogger("remote-install");

type RemoteArch = "x64" | "arm64";

export const ENGINE_VERSION = "45.3.4";
export const ENGINE_CHECKSUMS: Readonly<Record<RemoteArch, string>> = {
  x64: "696689916f56fc12dd3085527351751ff0845c37eda45df420fc0d7aecc841f3",
  arm64: "619d0431bc7653acb10af4f803538322b8665926daf0938b87e6139ffb004b9d",
};
const LAYOUT_VERSION = 1;
const CHECKSUM_PREFIX = 66;

const APP_RESOURCES = [
  "app.asar",
  "app.asar.unpacked",
  "managed-skills",
  "plugin-catalog",
  "agent-import",
  "cli",
  "agent-runtime",
  "desktop",
  "icons",
  "licenses",
];

const PROBE_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 30 * 60_000;
const ACTIVATE_TIMEOUT_MS = 15 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 20 * 60_000;

export interface RemoteInstallOptions {
  resourcesPath: string;
  cacheDirectory: string;
}

export interface InstalledRemote {
  port: number;
  session: string;
  state: "ready" | "busy" | "newer" | "failed";
  staysOn: boolean;
}

function run(command: string, args: readonly string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} stopped with code ${code ?? "unknown"}.`)),
    );
  });
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function filesUnder(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

function parseLastLine<Value>(text: string, decode: (value: unknown) => Value | null): Value {
  const line = text.trim().split("\n").at(-1) ?? "";
  let value: Value | null = null;
  try {
    value = decode(JSON.parse(line));
  } catch (error) {
    logger.warn("The other computer gave an answer that cannot be read.", toLogValue(error));
  }
  if (value === null) throw new Error("The other computer gave no clear answer.");
  return value;
}

interface RemoteProbe {
  arch: RemoteArch | null;
  installed: boolean;
}

function decodeProbe(value: unknown): RemoteProbe | null {
  if (!isDynamicRecord(value)) return null;
  const ready = value.system === "Linux" && value.musl === false && value.tools === true && value.service === true;
  return { arch: ready ? remoteArch(value.processor) : null, installed: value.installed === true };
}

function remoteArch(processor: unknown): RemoteArch | null {
  if (processor === "x86_64" || processor === "amd64") return "x64";
  return processor === "aarch64" || processor === "arm64" ? "arm64" : null;
}

function decodeActivation(value: unknown): InstalledRemote | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.link)) return null;
  const { state, staysOn, link } = value;
  if (state !== "ready" && state !== "busy" && state !== "newer" && state !== "failed") return null;
  if (typeof link.port !== "number" || typeof link.session !== "string") return null;
  return { state, staysOn: staysOn === true, port: link.port, session: link.session };
}

export function filesOfBundle(checksums: string, asked: string): string {
  const files = new Set(checksums.split("\n").map((line) => line.slice(CHECKSUM_PREFIX)));
  const wanted = new Set(asked.split("\n").filter((name) => name !== "" && files.has(name)));
  return [...wanted].map((name) => `${name}\n`).join("");
}

export class RemoteInstaller {
  readonly #options: RemoteInstallOptions;
  #version: Promise<RemoteVersion> | null = null;
  readonly #bundles = new Map<RemoteArch, Promise<string>>();

  constructor(options: RemoteInstallOptions) {
    this.#options = options;
  }

  async install(host: string, copying: () => void): Promise<InstalledRemote> {
    this.#version ??= this.#readVersion().catch((error) => {
      this.#version = null;
      throw error;
    });
    const version = await this.#version;
    const probe = parseLastLine(
      await runSsh(host, shellCommand(probeScript(version.id)), { timeoutMs: PROBE_TIMEOUT_MS }),
      decodeProbe,
    );
    const { arch } = probe;
    if (arch === null) throw new Error(sourceText("error.connector.computerNotSupported"));
    const staging = `.staging-${version.id}-${process.pid}-${Date.now()}`;
    if (!probe.installed) {
      copying();
      const bundle = await this.#bundle(arch, version);
      await this.#upload(host, bundle, staging);
    }
    const script = activateScript(version, staging);
    const answer = parseLastLine(
      await runSsh(host, "sh -s", { input: script, timeoutMs: ACTIVATE_TIMEOUT_MS }),
      decodeActivation,
    );
    if (answer.state !== "ready") logger.warn("The other computer kept its version.", { state: answer.state });
    return answer;
  }

  async #readVersion(): Promise<RemoteVersion> {
    const archive = join(this.#options.resourcesPath, "app.asar");
    const [digest, details] = await Promise.all([hashFile(archive), stat(archive)]);
    const id = createHash("sha256").update(`${LAYOUT_VERSION}:${ENGINE_VERSION}:${digest}`).digest("hex").slice(0, 32);
    return { id, schema: LATEST_SCHEMA_VERSION, builtAt: Math.floor(details.mtimeMs / 1000) };
  }

  async #bundle(arch: RemoteArch, version: RemoteVersion): Promise<string> {
    const known = this.#bundles.get(arch);
    if (known) {
      const target = await known;
      if (await stat(join(target, "checksums.txt")).catch(() => null)) return target;
      if (this.#bundles.get(arch) === known) this.#bundles.delete(arch);
      return this.#bundle(arch, version);
    }
    const bundle = this.#makeBundle(arch, version);
    this.#bundles.set(arch, bundle);
    bundle.catch(() => this.#bundles.delete(arch));
    return bundle;
  }

  async #makeBundle(arch: RemoteArch, version: RemoteVersion): Promise<string> {
    const { cacheDirectory, resourcesPath } = this.#options;
    const target = join(cacheDirectory, `bundle-${arch}-${version.id}`);
    if (await stat(join(target, "checksums.txt")).catch(() => null)) return target;
    await mkdir(cacheDirectory, { recursive: true, mode: 0o700 });
    for (const old of await readdir(cacheDirectory))
      if (old.startsWith(`bundle-${arch}-`) || old.startsWith(`making-${arch}-`))
        await rm(join(cacheDirectory, old), { recursive: true, force: true });
    const engine = await this.#engine(arch);
    const making = await mkdtemp(join(cacheDirectory, `making-${arch}-`));
    await run("/usr/bin/unzip", ["-q", engine, "-d", making]);
    await rename(join(making, "electron"), join(making, REMOTE_BINARY));
    const resources = join(making, "resources");
    await rm(join(resources, "default_app.asar"), { force: true });
    for (const name of APP_RESOURCES) {
      const source = join(resourcesPath, name);
      if (await stat(source).catch(() => null))
        await cp(source, join(resources, name), { recursive: true, verbatimSymlinks: true });
    }
    await this.#addMarionCode(arch, resources);
    const lines: string[] = [];
    for (const file of await filesUnder(making)) lines.push(`${await hashFile(join(making, file))}  ${file}`);
    await writeFile(join(making, "checksums.txt"), `${lines.join("\n")}\n`);
    await rename(making, target);
    return target;
  }

  async #addMarionCode(arch: RemoteArch, resources: string): Promise<void> {
    const source = join(this.#options.resourcesPath, "marion-code");
    const target = join(resources, "marion-code");
    await mkdir(target, { recursive: true });
    for (const name of ["dist", "package.json"]) await cp(join(source, name), join(target, name), { recursive: true });
    await run("/usr/bin/tar", ["-xzf", join(source, "servers", `linux-${arch}.tgz`), "-C", target]);
  }

  async #engine(arch: RemoteArch): Promise<string> {
    const path = join(this.#options.cacheDirectory, `engine-${ENGINE_VERSION}-${arch}.zip`);
    if ((await hashFile(path).catch(() => null)) === ENGINE_CHECKSUMS[arch]) return path;
    const url = `https://github.com/electron/electron/releases/download/v${ENGINE_VERSION}/electron-v${ENGINE_VERSION}-linux-${arch}.zip`;
    const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`The program files could not be downloaded (HTTP ${response.status}).`);
    const partial = `${path}.partial`;
    await writeFile(partial, Readable.from(response.body ?? []));
    if ((await hashFile(partial)) !== ENGINE_CHECKSUMS[arch]) {
      await rm(partial, { force: true });
      throw new Error("The downloaded program files did not arrive intact.");
    }
    await rename(partial, path);
    return path;
  }

  async #upload(host: string, bundle: string, staging: string): Promise<void> {
    const checksums = await readFile(join(bundle, "checksums.txt"), "utf8");
    const needed = await runSsh(host, shellCommand(reuseScript(staging)), {
      input: checksums,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    const list = join(this.#options.cacheDirectory, `${staging}.list`);
    await writeFile(list, filesOfBundle(checksums, needed));
    const tar = spawn("/usr/bin/tar", ["--no-xattrs", "-czf", "-", "-C", bundle, "-T", list], {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    try {
      await runSsh(host, shellCommand(unpackScript(staging)), { input: tar.stdout, timeoutMs: UPLOAD_TIMEOUT_MS });
    } finally {
      tar.kill();
      await rm(list, { force: true });
    }
  }
}
