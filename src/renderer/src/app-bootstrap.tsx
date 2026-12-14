import { flush, onSettled } from "solid-js";
import { appPort } from "./app-port";
import { useSettings } from "./features/settings/settings-context";
import { syncInterfaceZoomVariable } from "./interface-size";
import { installWindowResizeGuard } from "./window-resize-guard";

export function AppBootstrap() {
  const { setPendingPluginSlug, setSkillsMarketplaceOpen } = useSettings();

  onSettled(() => {
    const stopInterfaceZoom = syncInterfaceZoomVariable(document.documentElement);
    const stopResizeGuard = installWindowResizeGuard(document.documentElement);
    const receivePluginSlug = (slug: string) => {
      flush(() => {
        setPendingPluginSlug(slug);
        setSkillsMarketplaceOpen(true);
      });
    };
    const unsubscribePlugin = appPort().plugins.onOpenListing((slug) => {
      receivePluginSlug(slug);
    });
    void appPort()
      .plugins.takePendingListing()
      .then((slug) => slug && receivePluginSlug(slug))
      .catch(() => undefined);
    return () => {
      stopInterfaceZoom();
      stopResizeGuard();
      unsubscribePlugin();
    };
  });

  return null;
}
