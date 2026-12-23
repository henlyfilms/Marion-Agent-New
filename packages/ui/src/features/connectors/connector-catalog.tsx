import type { SkillCategory } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import type { JSX } from "@solidjs/web";
import { BitwardenTile, GitHubTile, GmailTile, OnePasswordTile, ProtonPassTile } from "../settings/brand-marks";
import type { ConnectorId } from "./connectors";

export interface ConnectorListing {
  title: AppTextKey;
  tagline: AppTextKey;
  category: SkillCategory;
  Mark: () => JSX.Element;
}

export const CONNECTOR_LISTINGS: Readonly<Record<ConnectorId, ConnectorListing>> = {
  github: {
    title: "connector.github.title",
    tagline: "marketplace.app.githubTagline",
    category: "coding",
    Mark: () => <GitHubTile />,
  },
  onepassword: {
    title: "connector.onePassword.title",
    tagline: "marketplace.app.onePasswordTagline",
    category: "productivity",
    Mark: () => <OnePasswordTile />,
  },
  bitwarden: {
    title: "connector.bitwarden.title",
    tagline: "marketplace.app.bitwardenTagline",
    category: "productivity",
    Mark: () => <BitwardenTile />,
  },
  protonpass: {
    title: "connector.protonPass.title",
    tagline: "marketplace.app.protonPassTagline",
    category: "productivity",
    Mark: () => <ProtonPassTile />,
  },
  gmail: {
    title: "connector.gmail.title",
    tagline: "marketplace.app.gmailTagline",
    category: "productivity",
    Mark: () => <GmailTile />,
  },
};
