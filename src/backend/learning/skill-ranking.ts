import { DatabaseSync } from "node:sqlite";
import { databaseRows, requiredStringColumn } from "../database/database-rows";
import { fusedRanking } from "./semantic-vectors";

interface RankedSkill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
}

function matchExpression(query: string): string | null {
  const terms = (query.normalize("NFKC").match(/[\p{L}\p{N}_]+/gu) ?? []).slice(0, 12);
  return terms.length === 0 ? null : terms.map((term) => `"${term}"*`).join(" OR ");
}

function keywordRanking(query: string, skills: readonly RankedSkill[]): string[] {
  const match = matchExpression(query);
  if (match === null || skills.length === 0) return [];
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE VIRTUAL TABLE skills USING fts5(skill_id UNINDEXED, name, description, tokenize='unicode61')");
    const insert = db.prepare("INSERT INTO skills (skill_id, name, description) VALUES (?, ?, ?)");
    for (const skill of skills) insert.run(skill.id, skill.name, skill.description);
    return databaseRows(
      db.prepare("SELECT skill_id FROM skills WHERE skills MATCH ? ORDER BY bm25(skills, 0, 2.0, 1.0)").all(match),
    ).map((row) => requiredStringColumn(row, "skill_id"));
  } finally {
    db.close();
  }
}

export function rankSkills<T extends RankedSkill>(
  query: string,
  skills: readonly T[],
  nearIds: readonly string[],
): T[] {
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const ranked = fusedRanking([keywordRanking(query, skills), nearIds.filter((id) => byId.has(id))], skills.length);
  return ranked.flatMap((id) => byId.get(id) ?? []);
}
