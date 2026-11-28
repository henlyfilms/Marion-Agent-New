type HostedSiteFramework = "vanilla" | "astro";
type HostedSiteStatus = "active" | "deleted" | "expired" | "blocked";

export interface HostedSiteSummary {
  id: string;
  hostname: string;
  url: string;
  title: string;
  description: string;
  framework: HostedSiteFramework;
  status: HostedSiteStatus;
  fileCount: number;
  size: number;
  expiresAt: string | null;
  updatedAt: string;
  serverId: string | null;
}
