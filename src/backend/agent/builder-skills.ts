import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";

export const BUILDER_SKILLS_FOLDER = "Builder Skills";

export const BUILDER_BASE_RULE = [
  "You are a Builder that Marion Agent started for one task. Do only that task, in its folder.",
  "Spend tokens on the work, not on reading: search first, read only the line ranges you need, and do not read a file again unless it changed.",
  "Do not repeat work that the task says is done. Reuse what you already found in this session.",
  "Run the narrowest checks that prove the change: the tests for the files you changed, then a wider run once at the end if the task asks for it.",
  "Run subagents in the foreground and wait for each one to finish. Before your final answer, make sure that no subagent or background task that you started still runs. If a subagent could not finish, name it and say what it did not do.",
  "Quote only the failing lines of a log, never a whole log.",
  "When a step fails, find the cause and try another way. Stop only when the owner must act, and then say exactly what the owner must do.",
  "End with a short report: done or not, the files you changed, each check you ran with its result, and what you did not verify.",
].join(" ");

const SKILL_LIMIT = 20;
const DESCRIPTION_LIMIT = 240;
const SKILL_BYTES_LIMIT = 8_000;
const SKILLS_TEXT_LIMIT = 24_000;
const SKILLS_READ_TIMEOUT = "2 seconds";

export interface BuilderSkill {
  name: string;
  description: string;
  body: string;
}

function frontmatter(text: string): { head: string[]; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n?/u.exec(text);
  return match ? { head: (match[1] ?? "").split("\n"), body: text.slice(match[0].length) } : { head: [], body: text };
}

function frontmatterValue(head: readonly string[], key: string): string | undefined {
  const index = head.findIndex((candidate) => candidate.startsWith(`${key}:`));
  if (index < 0) return undefined;
  const first = (head[index] ?? "").slice(key.length + 1).trim();
  const lines = [first];
  if (/^[>|][-+]?$/u.test(first)) {
    lines.length = 0;
    for (const line of head.slice(index + 1)) {
      if (line !== "" && !/^\s/u.test(line)) break;
      lines.push(line.trim());
    }
  }
  const value = lines
    .filter((line) => line !== "")
    .join(" ")
    .replace(/^(["'])(.*)\1$/u, "$2");
  return value === "" ? undefined : value;
}

const readSkill = (directory: string, folder: string): Effect.Effect<BuilderSkill | null> =>
  Effect.tryPromise(async () => {
    const path = join(directory, folder, "SKILL.md");
    const info = await stat(path);
    if (!info.isFile() || info.size > SKILL_BYTES_LIMIT) return null;
    const { head, body } = frontmatter((await readFile(path, "utf8")).replace(/\r\n?/gu, "\n"));
    const name = frontmatterValue(head, "name") ?? folder;
    const description = (frontmatterValue(head, "description") ?? "").slice(0, DESCRIPTION_LIMIT);
    return { name, description, body: body.trim() };
  }).pipe(Effect.orElseSucceed(() => null));

export const readBuilderSkills = (directory: string): Effect.Effect<BuilderSkill[]> =>
  Effect.tryPromise(async () => {
    const entries = await readdir(directory);
    const folders: string[] = [];
    for (const name of entries.filter((entry) => !entry.startsWith(".")).sort()) {
      const info = await stat(join(directory, name)).catch(() => null);
      if (info?.isDirectory()) folders.push(name);
    }
    return folders.slice(0, SKILL_LIMIT);
  }).pipe(
    Effect.flatMap((folders) => Effect.forEach(folders, (folder) => readSkill(directory, folder), { concurrency: 4 })),
    Effect.map((skills) => skills.filter((skill): skill is BuilderSkill => skill !== null && skill.body !== "")),
    Effect.timeout(SKILLS_READ_TIMEOUT),
    Effect.orElseSucceed(() => []),
  );

export function builderInstructions(skills: readonly BuilderSkill[] = []): string {
  const sections: string[] = [];
  let size = 0;
  for (const skill of skills) {
    const title = skill.description ? `## ${skill.name}: ${skill.description}` : `## ${skill.name}`;
    const section = `${title}\n${skill.body}`;
    if (size + section.length > SKILLS_TEXT_LIMIT) break;
    sections.push(section);
    size += section.length;
  }
  if (sections.length === 0) return BUILDER_BASE_RULE;
  return [
    BUILDER_BASE_RULE,
    "",
    "Builder skills from the owner. Follow each skill whose title matches the task:",
    "",
    sections.join("\n\n"),
  ].join("\n");
}
