import { readFile, writeFile } from "node:fs/promises";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";

const logger = createMarionLogger("sync-whats-new");

const WHATS_NEW_FILE = "src/renderer/src/features/updates/whats-new-releases.json";
const CHANGELOG_FILE = "CHANGELOG.md";

type GroupType = "added" | "changed" | "fixed";

interface Release {
  version: string;
  date: string;
  notices: string[];
  groups: { type: GroupType; items: string[] }[];
}

const GROUP_TYPES: Record<string, GroupType> = {
  Added: "added",
  Changed: "changed",
  Deprecated: "changed",
  Removed: "changed",
  Fixed: "fixed",
  Security: "fixed",
};

const GROUP_ORDER: readonly GroupType[] = ["added", "changed", "fixed"];

export function plainText(markdown: string): string {
  return markdown
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export function releaseFromChangelog(changelog: string, version: string): Release {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) throw new Error(`${CHANGELOG_FILE} has no section for ${version}.`);
  const heading = lines[start] ?? "";
  const date = /- (\d{4}-\d{2}-\d{2})/.exec(heading)?.[1] ?? new Date().toISOString().slice(0, 10);
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "));
  const body = lines.slice(start + 1, end === -1 ? undefined : end);

  const items = new Map<GroupType, string[]>();
  const notices: string[] = [];
  let group: GroupType | undefined;
  let current: string[] | undefined;
  const flush = () => {
    if (!current || !group) return;
    const raw = current.join(" ");
    const text = plainText(raw);
    if (text !== "") {
      const list = items.get(group) ?? [];
      list.push(text);
      items.set(group, list);
      for (const notice of raw.match(/\*\*[^*]+\*\*/g) ?? []) notices.push(plainText(notice));
    }
    current = undefined;
  };
  for (const line of body) {
    const groupHeading = /^### (.+)$/.exec(line);
    if (groupHeading) {
      flush();
      group = GROUP_TYPES[(groupHeading[1] ?? "").trim()] ?? "changed";
    } else if (line.startsWith("- ")) {
      flush();
      current = [line.slice(2)];
    } else if (current && line.trim() !== "") {
      current.push(line.trim());
    } else {
      flush();
    }
  }
  flush();

  const groups = GROUP_ORDER.flatMap((type) => {
    const list = items.get(type);
    return list && list.length > 0 ? [{ type, items: list }] : [];
  });
  if (groups.length === 0) throw new Error(`The ${version} section in ${CHANGELOG_FILE} has no items.`);
  return { version, date, notices: [...new Set(notices)], groups };
}

function otherReleases(parsed: ReturnType<typeof JSON.parse>, version: string): readonly object[] {
  if (!Array.isArray(parsed)) throw new Error(`${WHATS_NEW_FILE} must hold a list of releases.`);
  return parsed.filter((entry) => !(isDynamicRecord(entry) && entry.version === version));
}

if (import.meta.main) {
  const version = process.argv.find((arg) => arg.startsWith("--version="))?.slice("--version=".length);
  if (!version) throw new Error("Usage: bun scripts/sync-whats-new.ts --version=<x.y.z>");
  const release = releaseFromChangelog(await readFile(CHANGELOG_FILE, "utf8"), version);
  const parsed = JSON.parse(await readFile(WHATS_NEW_FILE, "utf8"));
  const rest = otherReleases(parsed, version);
  if (Array.isArray(parsed) && rest.length < parsed.length && !process.argv.includes("--replace")) {
    logger.info(`What's New already has ${version}. Keeping it. Pass --replace to rebuild it from ${CHANGELOG_FILE}.`);
    process.exit(0);
  }
  await writeFile(WHATS_NEW_FILE, `${JSON.stringify([release, ...rest], null, 2)}\n`);
  const count = release.groups.reduce((total, group) => total + group.items.length, 0);
  logger.info(`Added ${version} to What's New with ${count} items.`);
}
