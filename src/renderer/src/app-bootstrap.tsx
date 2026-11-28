import type { MarketplaceListingLink } from "@openbot/contracts/marketplace-links";
import { flush, onSettled } from "solid-js";
import { appPort } from "./app-port";
import { useSettings } from "./features/settings/settings-context";

export function AppBootstrap() {
  const { setPendingAgentTemplateId, setPendingPluginSlug, setPendingMarketplaceListing, setSkillsMarketplaceOpen } =
    useSettings();

  onSettled(() => {
    const receivePluginSlug = (slug: string) => {
      flush(() => {
        setPendingPluginSlug(slug);
        setSkillsMarketplaceOpen(true);
      });
    };
    const unsubscribePlugin = appPort().plugins.onOpenListing((slug) => {
      receivePluginSlug(slug);
    });
    const receiveMarketplaceListing = (link: MarketplaceListingLink) => {
      flush(() => {
        setPendingMarketplaceListing(link);
        setSkillsMarketplaceOpen(true);
      });
    };
    const unsubscribeMarketplace = appPort().marketplace.onOpenListing((link) => {
      receiveMarketplaceListing(link);
    });
    const receiveAgentTemplate = (id: string) => {
      flush(() => setPendingAgentTemplateId(id));
    };
    const unsubscribeAgentTemplate = appPort().agentTemplates.onOpenLink((id) => {
      receiveAgentTemplate(id);
    });
    void appPort()
      .plugins.takePendingListing()
      .then((slug) => slug && receivePluginSlug(slug))
      .catch(() => undefined);
    void appPort()
      .marketplace.takePendingListing()
      .then((link) => link && receiveMarketplaceListing(link))
      .catch(() => undefined);
    void appPort()
      .agentTemplates.takePendingLink()
      .then((id) => id && receiveAgentTemplate(id))
      .catch(() => undefined);
    return () => {
      unsubscribePlugin();
      unsubscribeMarketplace();
      unsubscribeAgentTemplate();
    };
  });

  return null;
}
