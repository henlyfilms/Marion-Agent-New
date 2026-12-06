import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HEADLESS_SUBAGENT_RULE } from "./coder-subagent-guard";

export const BUILDER_SKILLS_FOLDER = "Builder Skills";

export const BUILDER_BASE_RULE = [
  "You are a Builder that Marion Agent started for one task. Do only that task, in its folder.",
  "Spend tokens on the work, not on reading: search first, read only the line ranges you need, and do not read a file again unless it changed.",
  "Do not repeat work that the task says is done. Reuse what you already found in this session.",
  "Run the narrowest checks that prove the change: the tests for the files you changed, then a wider run once at the end if the task asks for it.",
  "Quote only the failing lines of a log, never a whole log.",
  "When a step fails, find the cause and try another way. Stop only when the owner must act, and then say exactly what the owner must do.",
  "End with a short report: done or not, the files you changed, each check you ran with its result, and what you did not verify.",
].join(" ");

const SKILL_LIMIT = 20;
const DESCRIPTION_LIMIT = 240;

export interface BuilderSkill {
  name: string;
  description: string;
  path: string;
}

function frontmatterValue(text: string, key: string): string | undefined {
  const head = /^---\n([\s\S]*?)\n---/u.exec(text)?.[1];
  const line = head?.split("\n").find((candidate) => candidate.startsWith(`${key}:`));
  const value = line
    ?.slice(key.length + 1)
    .trim()
    .replace(/^(["'])(.*)\1$/u, "$2");
  return value === "" ? undefined : value;
}

export function readBuilderSkills(directory: string): BuilderSkill[] {
  let entries: string[];
  try {
    entries = readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
  return entries.slice(0, SKILL_LIMIT).flatMap((folder) => {
    const path = join(directory, folder, "SKILL.md");
    try {
      const text = readFileSync(path, "utf8");
      const name = frontmatterValue(text, "name") ?? folder;
      const description = (frontmatterValue(text, "description") ?? "").slice(0, DESCRIPTION_LIMIT);
      return [{ name, description, path }];
    } catch {
      return [];
    }
  });
}

export function builderInstructions(skills: readonly BuilderSkill[] = []): string {
  const rules = `${HEADLESS_SUBAGENT_RULE} ${BUILDER_BASE_RULE}`;
  if (skills.length === 0) return rules;
  const index = skills.map((skill) =>
    skill.description ? `- ${skill.name}: ${skill.description} (${skill.path})` : `- ${skill.name} (${skill.path})`,
  );
  return [
    rules,
    "",
    "Builder skills from the owner. Before you start, read the SKILL.md of each skill whose description matches the task, and follow it:",
    ...index,
  ].join("\n");
}
