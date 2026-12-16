import { msg } from "gt-react";

import { isMarionAgentEmbedded } from "./marionAgentHostBridge";

const DESKTOP_ONLY_MESSAGES = {
  embedded: msg("Not available inside Marion Agent yet."),
  browser: msg("Only available in the desktop app."),
  embeddedBrowserPreview: msg("Browser previews are not available inside Marion Agent yet."),
  browserPreview: msg("Browser previews are only available in the Marion Code desktop app."),
} as const;

export function desktopOnlyMessage(): string {
  return isMarionAgentEmbedded() ? DESKTOP_ONLY_MESSAGES.embedded : DESKTOP_ONLY_MESSAGES.browser;
}

export function browserPreviewUnavailableMessage(): string {
  return isMarionAgentEmbedded()
    ? DESKTOP_ONLY_MESSAGES.embeddedBrowserPreview
    : DESKTOP_ONLY_MESSAGES.browserPreview;
}
