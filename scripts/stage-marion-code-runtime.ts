import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { Schema } from "effect";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { findRuntimeLoadedPackages } from "./marion-code-runtime-imports";

const ROOT = resolve(import.meta.dirname, "..");
const MARION_CODE_ROOT = join(ROOT, "marion-code");
const SERVER_DIST = join(MARION_CODE_ROOT, "apps", "server", "dist");
const TARGET = readStageTarget(process.argv);
const STAGE_ROOT = join(ROOT, ".marion-build", TARGET.folder);
const STAGE_DIST = join(STAGE_ROOT, "dist");
const FALLBACK_PNPM_SPEC = "pnpm@12.21.0";

const RUNTIME_EXTERNAL_PREFIXES = [
  "playwright-core",
  "node-pty",
  "ffi-rs",
  "@yuuang/",
  "@ff-labs/",
  "transcribe-cpp",
  "@transcribe-cpp/",
  "koffi",
  "@koromix/",
  "@breezystack/lamejs",
  "speech-rule-engine",
  "@xmldom/xmldom",
  "commander",
  "wicked-good-xpath",
  "@napi-rs/keyring",
  "@clerk/electron-passkeys",
  "node-gyp-build",
  "node-addon-api",
  "bufferutil",
  "utf-8-validate",
] as const;

interface StageTarget {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly folder: string;
}

function readStageTarget(args: readonly string[]): StageTarget {
  const value = args.find((arg) => arg.startsWith("--target="))?.slice("--target=".length);
  if (value === undefined) return { platform: process.platform, arch: process.arch, folder: "marion-code" };
  if (value === "linux-x64" || value === "linux-arm64")
    return { platform: "linux", arch: value.slice("linux-".length), folder: `marion-code-${value}` };
  throw new Error(`The target ${value} is not supported. Use linux-x64 or linux-arm64.`);
}

const SERVER_TARGETS = ["linux-x64", "linux-arm64"] as const;
const VOICE_PACKAGES = ["transcribe-cpp", "@transcribe-cpp"];

const StringMap = Schema.Record(Schema.String, Schema.String);
const BooleanMap = Schema.Record(Schema.String, Schema.Boolean);

const WorkspaceManifestSchema = Schema.Struct({
  catalog: Schema.optionalKey(StringMap),
  overrides: Schema.optionalKey(StringMap),
  patchedDependencies: Schema.optionalKey(StringMap),
  allowBuilds: Schema.optionalKey(BooleanMap),
  minimumReleaseAgeExclude: Schema.optionalKey(Schema.Array(Schema.String)),
});

const PackageManifestSchema = Schema.Struct({
  packageManager: Schema.optionalKey(Schema.String),
  engines: Schema.optionalKey(StringMap),
  dependencies: Schema.optionalKey(StringMap),
});

interface StageWorkspaceConfig {
  readonly supportedArchitectures: {
    readonly os: readonly string[];
    readonly cpu: readonly string[];
    readonly libc?: readonly string[];
  };
  readonly nodeLinker: "hoisted";
  readonly allowBuilds?: Readonly<Record<string, boolean>>;
  readonly patchedDependencies?: Readonly<Record<string, string>>;
  readonly overrides?: Readonly<Record<string, string>>;
  readonly minimumReleaseAgeExclude?: readonly string[];
}

const decodeWorkspaceManifest = Schema.decodeUnknownSync(WorkspaceManifestSchema);
const decodePackageManifest = Schema.decodeUnknownSync(PackageManifestSchema);

function isRuntimeExternalDependency(id: string): boolean {
  return RUNTIME_EXTERNAL_PREFIXES.some((prefix) => id.startsWith(prefix));
}

function resolveCatalogDependencies(
  dependencies: Readonly<Record<string, string>>,
  catalog: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).map(([name, spec]) => {
      if (!spec.startsWith("catalog:")) {
        return [name, spec];
      }
      const catalogKey = spec.slice("catalog:".length).trim();
      const selector = name.split(">").at(-1) ?? name;
      const versionIndex = selector.indexOf("@", 1);
      const packageName = versionIndex === -1 ? selector : selector.slice(0, versionIndex);
      const lookupKey = catalogKey.length > 0 ? catalogKey : packageName;
      const resolved = catalog[lookupKey];
      if (!resolved) {
        throw new Error(`Missing catalog entry for ${name} (${lookupKey}).`);
      }
      return [name, resolved];
    }),
  );
}

function resolveFffNativeDependencies(
  platform: NodeJS.Platform,
  arch: string,
  version: string,
): Record<string, string> {
  if (platform === "darwin") {
    return { [`@ff-labs/fff-bin-darwin-${arch}`]: version };
  }
  if (platform === "win32") {
    return { [`@ff-labs/fff-bin-win32-${arch}`]: version };
  }
  return { [`@ff-labs/fff-bin-linux-${arch}-gnu`]: version };
}

function getPatchedDependencyPackageName(patchKey: string): string {
  const versionSeparator = patchKey.lastIndexOf("@");
  return versionSeparator > 0 ? patchKey.slice(0, versionSeparator) : patchKey;
}

function selectStagePatchedDependencies(
  patchedDependencies: Readonly<Record<string, string>>,
  dependencies: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(patchedDependencies).filter(([patchKey]) =>
      Object.hasOwn(dependencies, getPatchedDependencyPackageName(patchKey)),
    ),
  );
}

function resolvePnpmCommand(cwd: string, packageManager?: string): { command: string; prefix: readonly string[] } {
  const direct = spawnSync("pnpm", ["--version"], { cwd, stdio: "ignore" });
  if (direct.status === 0) {
    return { command: "pnpm", prefix: [] };
  }
  const viaShell = spawnSync("sh", ["-c", 'exec pnpm "$@"', "pnpm", "--version"], { cwd, stdio: "ignore" });
  if (viaShell.status === 0) {
    return { command: "sh", prefix: ["-c", 'exec pnpm "$@"', "pnpm"] };
  }
  const spec = packageManager?.startsWith("pnpm@") ? packageManager : FALLBACK_PNPM_SPEC;
  return { command: "npx", prefix: ["--yes", spec] };
}

function runPnpm(args: readonly string[], cwd: string, packageManager?: string): void {
  const { command, prefix } = resolvePnpmCommand(cwd, packageManager);
  const result = spawnSync(command, [...prefix, ...args], {
    cwd,
    stdio: "inherit",
    env: process.env,
  });
  if (result.status !== 0) {
    throw new Error(`pnpm ${args.join(" ")} failed with status ${String(result.status ?? 1)}.`);
  }
}

function stripSourceMaps(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      stripSourceMaps(full);
    } else if (entry.name.endsWith(".map")) {
      rmSync(full, { force: true });
    }
  }
}

function removeNestedBinDirectories(root: string): void {
  if (!existsSync(root)) return;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const child = join(root, entry.name);
    if (entry.name === ".bin") {
      rmSync(child, { recursive: true, force: true });
      continue;
    }
    const stats = lstatSync(child);
    if (stats.isDirectory()) {
      removeNestedBinDirectories(child);
    }
  }
}

function pruneForeignNodePtyPrebuilds(stageRoot: string, platformKey: string): void {
  const prebuildsDir = join(stageRoot, "node_modules", "node-pty", "prebuilds");
  if (!existsSync(prebuildsDir)) return;
  for (const entry of readdirSync(prebuildsDir)) {
    if (entry !== platformKey) {
      rmSync(join(prebuildsDir, entry), { recursive: true, force: true });
    }
  }
}

const InstalledManifestSchema = Schema.Struct({ version: Schema.String });
const decodeInstalledManifest = Schema.decodeUnknownSync(InstalledManifestSchema);

function installedVersion(name: string): string | null {
  for (const base of [join(MARION_CODE_ROOT, "apps", "server"), MARION_CODE_ROOT]) {
    const manifest = join(base, "node_modules", name, "package.json");
    if (existsSync(manifest)) return decodeInstalledManifest(JSON.parse(readFileSync(manifest, "utf8"))).version;
  }
  return null;
}

function selectRuntimeLoadedDependencies(
  serverDependencies: Readonly<Record<string, string>>,
  runtimeLoaded: ReadonlyMap<string, readonly string[]>,
): Record<string, string> {
  return Object.fromEntries(Object.entries(serverDependencies).filter(([name]) => runtimeLoaded.has(name)));
}

function assertRuntimePackagesResolve(runtimeLoaded: ReadonlyMap<string, readonly string[]>): void {
  const missing = [...runtimeLoaded]
    .filter(([name]) => installedVersion(name) !== null)
    .filter(([name]) => !existsSync(join(STAGE_ROOT, "node_modules", name, "package.json")))
    .map(([name, files]) => `${name} (loaded by ${files.slice(0, 3).join(", ")})`);
  if (missing.length > 0) {
    throw new Error(
      `The Marion Code runtime is missing packages that its server loads at run time: ${missing.join("; ")}.`,
    );
  }
}

function pinToInstalledVersions(dependencies: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(dependencies).map(([name, spec]) => [name, installedVersion(name) ?? spec]));
}

function listFiles(root: string, folder = root): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .flatMap((entry) => {
      const full = join(folder, entry.name);
      return entry.isDirectory() ? listFiles(root, full) : [relative(root, full)];
    })
    .sort();
}

function checksums(root: string, folders: readonly string[]): string {
  return folders
    .flatMap((folder) => listFiles(join(root, folder)).map((file) => join(folder, file)))
    .map(
      (file) =>
        `${createHash("sha256")
          .update(readFileSync(join(root, file)))
          .digest("hex")}  ${file}\n`,
    )
    .join("");
}

/** Another computer never goes back to a server that does not know its database. */
function newestMigration(): number {
  const folder = join(MARION_CODE_ROOT, "apps", "server", "src", "persistence", "Migrations");
  return Math.max(...readdirSync(folder).map((name) => Number(/^(\d+)_/u.exec(name)?.[1] ?? 0)));
}

function pruneServerPackages(stageRoot: string): void {
  const modules = join(stageRoot, "node_modules");
  for (const name of VOICE_PACKAGES) rmSync(join(modules, name), { recursive: true, force: true });
  for (const scope of readdirSync(modules).filter((name) => name.startsWith("@"))) {
    for (const name of readdirSync(join(modules, scope)))
      if (name.endsWith("-musl")) rmSync(join(modules, scope, name), { recursive: true, force: true });
  }
}

function run(command: string, args: readonly string[], cwd: string): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    });
    child.once("error", fail);
    child.once("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} failed with status ${code}.`))));
  });
}

async function packServers(nodeEngineRange: string): Promise<void> {
  const servers = join(STAGE_ROOT, "servers");
  mkdirSync(servers, { recursive: true });
  const id = createHash("sha256");
  const files = checksums(STAGE_ROOT, ["dist"]);
  writeFileSync(join(STAGE_ROOT, "checksums.txt"), files, "utf8");
  id.update(files);
  const packages = await Promise.all(
    SERVER_TARGETS.map(async (target) => {
      await run("bun", [import.meta.path, `--target=${target}`], ROOT);
      const root = join(ROOT, ".marion-build", `marion-code-${target}`);
      pruneServerPackages(root);
      const sums = checksums(root, ["node_modules"]);
      writeFileSync(join(root, "packages.sha256"), sums, "utf8");
      await run(
        "tar",
        ["--no-xattrs", "-czf", join(servers, `${target}.tgz`), "-C", root, "node_modules", "packages.sha256"],
        ROOT,
      );
      return sums;
    }),
  );
  for (const sums of packages) id.update(sums);
  const manifest = {
    id: id.digest("hex").slice(0, 32),
    schema: newestMigration(),
    builtAt: Math.floor(Date.now() / 1000),
    nodeEngineRange,
  };
  writeFileSync(join(servers, "bundle.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function main(): Promise<void> {
  const rebuild = process.argv.includes("--rebuild");
  const rootManifest = decodePackageManifest(JSON.parse(readFileSync(join(MARION_CODE_ROOT, "package.json"), "utf8")));
  const serverManifest = decodePackageManifest(
    JSON.parse(readFileSync(join(MARION_CODE_ROOT, "apps", "server", "package.json"), "utf8")),
  );
  const workspace = decodeWorkspaceManifest(
    parseYaml(readFileSync(join(MARION_CODE_ROOT, "pnpm-workspace.yaml"), "utf8")),
  );
  const packageManager = rootManifest.packageManager;

  if (!existsSync(join(MARION_CODE_ROOT, "node_modules"))) {
    runPnpm(["install", "--frozen-lockfile"], MARION_CODE_ROOT, packageManager);
  }
  if (rebuild || !existsSync(join(SERVER_DIST, "bin.mjs")) || !existsSync(join(SERVER_DIST, "client"))) {
    runPnpm(["run", "build"], MARION_CODE_ROOT, packageManager);
  }

  const catalog = workspace.catalog ?? {};
  const resolvedServerDeps = resolveCatalogDependencies(serverManifest.dependencies ?? {}, catalog);
  const runtimeLoaded = findRuntimeLoadedPackages(SERVER_DIST);
  const externalDeps = pinToInstalledVersions({
    ...Object.fromEntries(Object.entries(resolvedServerDeps).filter(([name]) => isRuntimeExternalDependency(name))),
    ...selectRuntimeLoadedDependencies(resolvedServerDeps, runtimeLoaded),
  });
  const fffNodeVersion = externalDeps["@ff-labs/fff-node"] ?? resolvedServerDeps["@ff-labs/fff-node"];
  const dependencies: Record<string, string> = {
    ...externalDeps,
    ...(fffNodeVersion ? resolveFffNativeDependencies(TARGET.platform, TARGET.arch, fffNodeVersion) : {}),
  };
  const patchedDependencies = selectStagePatchedDependencies(workspace.patchedDependencies ?? {}, dependencies);
  const overrides = resolveCatalogDependencies(workspace.overrides ?? {}, catalog);

  rmSync(STAGE_ROOT, { recursive: true, force: true });
  mkdirSync(STAGE_ROOT, { recursive: true });

  writeFileSync(
    join(STAGE_ROOT, "package.json"),
    `${JSON.stringify(
      {
        name: "marion-code-runtime",
        private: true,
        type: "module",
        ...(packageManager ? { packageManager } : {}),
        dependencies,
      },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const supportedArchitectures =
    TARGET.platform === "linux"
      ? { os: [TARGET.platform], cpu: [TARGET.arch], libc: ["glibc"] }
      : { os: [TARGET.platform], cpu: [TARGET.arch] };

  const stageWorkspaceConfig: StageWorkspaceConfig = {
    supportedArchitectures,
    nodeLinker: "hoisted",
    ...(workspace.allowBuilds ? { allowBuilds: workspace.allowBuilds } : {}),
    ...(Object.keys(patchedDependencies).length > 0 ? { patchedDependencies } : {}),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {}),
    ...(workspace.minimumReleaseAgeExclude ? { minimumReleaseAgeExclude: workspace.minimumReleaseAgeExclude } : {}),
  };

  writeFileSync(join(STAGE_ROOT, "pnpm-workspace.yaml"), stringifyYaml(stageWorkspaceConfig), "utf8");
  if (Object.keys(patchedDependencies).length > 0) {
    cpSync(join(MARION_CODE_ROOT, "patches"), join(STAGE_ROOT, "patches"), { recursive: true });
  }

  runPnpm(["install", "--prod", "--no-frozen-lockfile"], STAGE_ROOT, packageManager);

  const platformKey = `${TARGET.platform}-${TARGET.arch}`;
  pruneForeignNodePtyPrebuilds(STAGE_ROOT, platformKey);
  removeNestedBinDirectories(join(STAGE_ROOT, "node_modules"));
  for (const entry of [
    "pnpm-workspace.yaml",
    "pnpm-lock.yaml",
    "patches",
    join("node_modules", ".pnpm"),
    join("node_modules", ".modules.yaml"),
    join("node_modules", ".pnpm-workspace-state-v1.json"),
    join("node_modules", ".bin"),
  ]) {
    rmSync(join(STAGE_ROOT, entry), { recursive: true, force: true });
  }

  rmSync(STAGE_DIST, { recursive: true, force: true });
  cpSync(SERVER_DIST, STAGE_DIST, { recursive: true });
  stripSourceMaps(STAGE_DIST);
  assertRuntimePackagesResolve(runtimeLoaded);

  writeFileSync(
    join(STAGE_ROOT, "package.json"),
    `${JSON.stringify({ name: "marion-code-runtime", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );

  if (TARGET.folder === "marion-code") await packServers(serverManifest.engines?.node ?? "");
}

await main();
