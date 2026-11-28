export const OPENBOT_PLUGIN_HOST = "plugins";

const PLUGIN_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/u;

export function isPluginSlug(value: string): boolean {
  return PLUGIN_SLUG_PATTERN.test(value);
}

export function pluginLinkText(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return `${host.replace(/^www\./, "")}${pathname === "/" ? "" : pathname.replace(/\/$/, "")}`;
  } catch {
    return url;
  }
}
