import { type ScopedThreadRef, ThreadId } from "@marion-code/contracts";
import { useNavigate } from "@tanstack/react-router";
import { msg } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { useOpenLocalWorkspace } from "../hooks/useOpenLocalWorkspace";
import { reportProjectFailure } from "../hooks/useProjectGroupUpdate";
import {
  updateClientSettings,
  useClientSettings,
  useClientSettingsHydrated,
} from "../hooks/useSettings";
import { useTheme } from "../hooks/useTheme";
import { useThreadActions } from "../hooks/useThreadActions";
import { m } from "../i18n/messages";
import { applyMarionAgentAppearance } from "../lib/marionAgentAppearance";
import { hasCommandForKeyDown } from "../shortcuts/dispatcher";
import {
  claimEmbeddedPanelMotionDefault,
  EMBEDDED_PANEL_ANIMATION_DURATION_MS,
} from "../lib/marionAgentPanelMotion";
import {
  installMarionAgentHostBridge,
  isMarionAgentEmbedded,
  postToMarionAgentHost,
  setMarionCodeShortcutOwner,
  type MarionAgentOpenRequest,
  subscribeMarionAgentOpenRequests,
  subscribeMarionAgentThemeSync,
} from "../lib/marionAgentHostBridge";
import { requestUsagePrices } from "../lib/usagePriceRequest";

function detectHostPlatform(): "darwin" | "linux" | "win32" {
  const platform = typeof navigator !== "undefined" ? navigator.platform.toLowerCase() : "";
  if (platform.includes("mac")) return "darwin";
  if (platform.includes("win")) return "win32";
  return "linux";
}

export function MarionAgentBridgeCoordinator() {
  const openLocalWorkspace = useOpenLocalWorkspace();
  const { unarchiveThread } = useThreadActions();
  const { refreshTheme } = useTheme();
  const queueRef = useRef(Promise.resolve());
  const readySignaledRef = useRef(false);
  const requestSeqRef = useRef(0);
  const clientSettingsHydrated = useClientSettingsHydrated();
  const panelAnimationDurationMs = useClientSettings(
    (settings) => settings.panelAnimationDurationMs,
  );

  const navigate = useNavigate();
  const unarchive = async (threadRef: ScopedThreadRef) => {
    const result = await unarchiveThread(threadRef, { keepSessionArchived: true });
    reportProjectFailure(m(msg("Failed to unarchive thread")), result);
    return result._tag === "Success";
  };
  const openRequest = useEffectEvent(async (request: MarionAgentOpenRequest) => {
    if (request.kind === "usage-prices") {
      requestUsagePrices({ model: request.model });
      await navigate({ to: "/usage" });
      window.focus();
      return;
    }
    const activation = {
      version: 1,
      requestId: `marion-agent-${++requestSeqRef.current}`,
      type: "open-workspace",
      platform: detectHostPlatform(),
      workspaceRoot: request.workspaceRoot,
    } as const;
    const response =
      request.kind === "thread"
        ? await openLocalWorkspace.openExistingThread(
            activation,
            ThreadId.make(request.threadId),
            request.unarchive === true ? unarchive : undefined,
          )
        : await openLocalWorkspace.open(activation);
    if (!response.ok) {
      console.warn("[marion-agent-bridge] The host open request failed.", {
        kind: request.kind,
        code: response.code,
        message: response.message,
      });
      return;
    }
    if (request.kind === "thread") window.focus();
  });

  const applyTheme = useEffectEvent((appearance: "light" | "soft" | "dark") => {
    applyMarionAgentAppearance(appearance);
    refreshTheme();
  });

  useEffect(() => setMarionCodeShortcutOwner(hasCommandForKeyDown), []);

  useEffect(() => {
    installMarionAgentHostBridge();
    const unsubscribeTheme = subscribeMarionAgentThemeSync((appearance) => {
      applyTheme(appearance);
    });
    return () => {
      unsubscribeTheme();
    };
  }, []);

  const applyEmbeddedPanelMotionDefault = useEffectEvent(() => {
    if (!claimEmbeddedPanelMotionDefault(panelAnimationDurationMs, window.localStorage)) return;
    void updateClientSettings({ panelAnimationDurationMs: EMBEDDED_PANEL_ANIMATION_DURATION_MS });
  });

  useEffect(() => {
    if (!clientSettingsHydrated || !isMarionAgentEmbedded()) return;
    applyEmbeddedPanelMotionDefault();
  }, [clientSettingsHydrated]);

  useEffect(() => {
    if (!openLocalWorkspace.ready) return;
    if (!readySignaledRef.current && isMarionAgentEmbedded()) {
      readySignaledRef.current = true;
      postToMarionAgentHost({ type: "marion-code:ready" });
    }
    const unsubscribeOpenRequests = subscribeMarionAgentOpenRequests((request) => {
      queueRef.current = queueRef.current
        .then(() => openRequest(request))
        .catch((error: unknown) => {
          console.warn("[marion-agent-bridge] The host open request failed.", {
            kind: request.kind,
            error,
          });
        });
    });
    return () => {
      unsubscribeOpenRequests();
    };
  }, [openLocalWorkspace.ready]);

  return null;
}
