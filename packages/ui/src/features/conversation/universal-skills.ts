export interface UniversalSkillGroups<T> {
  universal: T[];
  others: T[];
}

export function groupUniversalSkills<T>(
  skills: readonly T[],
  skillIdOf: (skill: T) => string,
  universalIds: ReadonlySet<string>,
): UniversalSkillGroups<T> {
  const universal: T[] = [];
  const others: T[] = [];
  for (const skill of skills) (universalIds.has(skillIdOf(skill)) ? universal : others).push(skill);
  return { universal, others };
}
