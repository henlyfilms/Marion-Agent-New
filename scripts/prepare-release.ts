import { readFile, rm, writeFile } from "node:fs/promises";
import { isDynamicRecord, isOneOf, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { assembleSection, FRAGMENT_DIR, releaseFragments, releaseNotesProblems, UNRELEASED } from "./release-notes";

const logger = createMarionLogger("prepare-release");

type Increment = "major" | "minor" | "patch";

interface ReleaseTarget {
  name: string;
  changelog: string;
  fragmentDir: string;
  versionFiles: readonly string[];
  next: string;
}

const DESKTOP: ReleaseTarget = {
  name: "Marion Agent",
  changelog: "CHANGELOG.md",
  fragmentDir: FRAGMENT_DIR,
  versionFiles: ["package.json"],
  next: "commit package.json, CHANGELOG.md, changelog.d and the What's New file (docs/RELEASING.md)",
};

const VERSION_FIELD = /("version"\s*:\s*")([^"]*)(")/;

const args = process.argv.slice(2);
const increment = args.find((arg) => !arg.startsWith("--"));
const exactVersion = args.find((arg) => arg.startsWith("--version="))?.slice("--version=".length);
if (exactVersion === undefined && !isOneOf(["major", "minor", "patch"] as const, increment)) {
  throw new Error("Usage: bun scripts/prepare-release.ts <major|minor|patch> | --version=<x.y.z>");
}
const target = DESKTOP;

const versionSources = await Promise.all(target.versionFiles.map((path) => readFile(path, "utf8")));
const versions = versionSources.map((source, index) => fileVersion(source, target.versionFiles[index] ?? ""));
const currentVersion = versions[0] ?? "";
if (versions.some((version) => version !== currentVersion)) {
  throw new Error(`${target.versionFiles.join(" and ")} must have the same version.`);
}
const changelog = await readFile(target.changelog, "utf8");
const nextVersion =
  exactVersion === undefined
    ? bumpVersion(currentVersion, isOneOf(["major", "minor", "patch"] as const, increment) ? increment : "patch")
    : checkedExactVersion(currentVersion, exactVersion);
const releaseHeading = `## [${nextVersion}] - ${new Date().toISOString().slice(0, 10)}`;
if (changelog.includes(`## [${nextVersion}]`)) {
  throw new Error(`${target.changelog} already contains ${nextVersion}`);
}
const lines = changelog.split("\n");
const unreleased = lines.findIndex((line) => line.startsWith(`## [${UNRELEASED}]`));
if (unreleased === -1) throw new Error(`${target.changelog} has no "## [${UNRELEASED}]" section.`);
const nextRelease = lines.findIndex((line, index) => index > unreleased && line.startsWith("## "));
const unreleasedEnd = nextRelease === -1 ? lines.length : nextRelease;
const fragments = await releaseFragments(target.fragmentDir);
const section = assembleSection([
  lines.slice(unreleased + 1, unreleasedEnd).join("\n"),
  ...(await Promise.all(fragments.map((path) => readFile(path, "utf8")))),
]);
const nextChangelog = [
  ...lines.slice(0, unreleased + 1),
  "",
  releaseHeading,
  "",
  section,
  "",
  ...lines.slice(unreleasedEnd),
].join("\n");

const problems = releaseNotesProblems(nextChangelog, nextVersion);
if (problems.length > 0) {
  throw new Error(
    [
      `Write the release notes for ${nextVersion} in ${target.fragmentDir}/ first:`,
      ...problems.map((problem) => `- ${problem}`),
      "See docs/RELEASING.md#release-notes.",
    ].join("\n"),
  );
}

const versionWrites = target.versionFiles.map((path, index) => ({
  path,
  text: withVersion(versionSources[index] ?? "", path, nextVersion),
}));
await Promise.all([
  ...versionWrites.map(({ path, text }) => writeFile(path, text)),
  writeFile(target.changelog, nextChangelog),
]);
await Promise.all(fragments.map((path) => rm(path)));

logger.info(`Prepared ${target.name} v${nextVersion} from ${fragments.length} fragments. Review, then ${target.next}.`);

function fileVersion(source: string, path: string): string {
  const version = VERSION_FIELD.exec(source)?.[2];
  const parsed = JSON.parse(source);
  const expected = isDynamicRecord(parsed) ? parsed.version : undefined;
  if (version === undefined || !isString(expected) || version !== expected) {
    throw new Error(`${path} has no valid version.`);
  }
  return version;
}

function withVersion(source: string, path: string, version: string): string {
  const next = source.replace(VERSION_FIELD, `$1${version}$3`);
  if (fileVersion(next, path) !== version) throw new Error(`Could not set the version in ${path}.`);
  return next;
}

function checkedExactVersion(current: string, version: string): string {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(value)?.slice(1).map(Number);
  const next = parse(version);
  const now = parse(current);
  if (!next || !now) throw new Error(`Version is not semver: ${version}`);
  const order = (next[0] ?? 0) - (now[0] ?? 0) || (next[1] ?? 0) - (now[1] ?? 0) || (next[2] ?? 0) - (now[2] ?? 0);
  if (order <= 0) throw new Error(`Version ${version} must be higher than ${current}.`);
  return version;
}

function bumpVersion(version: string, selectedIncrement: Increment): string {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`Package version is not semver: ${version}`);

  let major = Number(match[1]);
  let minor = Number(match[2]);
  let patch = Number(match[3]);
  if (selectedIncrement === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (selectedIncrement === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}
