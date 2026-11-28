export const OPENBOT_MARKETPLACE_HOST = "marketplace";

export type MarketplaceListingKind = "agent" | "skill";

export interface MarketplaceListingLink {
  kind: MarketplaceListingKind;
  id: string;
}

const MARKETPLACE_AGENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,127}$/u;

const MARKETPLACE_SKILL_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export function isMarketplaceAgentId(value: string): boolean {
  return MARKETPLACE_AGENT_ID_PATTERN.test(value);
}

export function isMarketplaceSkillSlug(value: string): boolean {
  return MARKETPLACE_SKILL_SLUG_PATTERN.test(value);
}
