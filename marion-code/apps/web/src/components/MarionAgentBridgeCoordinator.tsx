import { useEffect, useEffectEvent, useRef } from "react";

import { useOpenLocalWorkspace } from "../hooks/useOpenLocalWorkspace";
import { useTheme } from "../hooks/useTheme";
import {
  installMarionAgentHostBridge,
  isMarionAgentEmbedded,
  postToMarionAgentHost,
  subscribeMarionAgentThemeSync,
  subscribeMarionAgentWorkspaceOpen,
} from "../lib/marionAgentHostBridge";

function detectHostPlatform(): "darwin" | "linux" | "win32" {
  const platform = typeof navigator !== "undefined" ? navigator.platform.toLowerCase() : "";
  if (platform.includes("mac")) return "darwin";
  if (platform.includes("win")) return "win32";
  return "linux";
}

export function MarionAgentBridgeCoordinator() {
  const openLocalWorkspace = useOpenLocalWorkspace();
  const { setAppearanceMode } = useTheme();
  const queueRef = useRef(Promise.resolve());
  const readySignaledRef = useRef(false);
  const requestSeqRef = useRef(0);

  const openWorkspace = useEffectEvent(async (workspaceRoot: string) => {
    const requestId = `marion-agent-${++requestSeqRef.current}`;
    await openLocalWorkspace.open({
      version: 1,
      requestId,
      type: "open-workspace",
      platform: detectHostPlatform(),
      workspaceRoot,
    });
  });

  const applyTheme = useEffectEvent((appearance: "light" | "soft" | "dark") => {
    setAppearanceMode(appearance === "dark" ? "dark" : "light");
  });

  useEffect(() => {
    installMarionAgentHostBridge();
    const unsubscribeTheme = subscribeMarionAgentThemeSync((appearance) => {
      applyTheme(appearance);
    });
    return () => {
      unsubscribeTheme();
    };
  }, []);

  useEffect(() => {
    if (!openLocalWorkspace.ready) return;
    if (!readySignaledRef.current && isMarionAgentEmbedded()) {
      readySignaledRef.current = true;
      postToMarionAgentHost({ type: "marion-code:ready" });
    }
    const unsubscribeWorkspace = subscribeMarionAgentWorkspaceOpen((workspaceRoot) => {
      queueRef.current = queueRef.current
        .then(() => openWorkspace(workspaceRoot))
        .catch(() => undefined);
    });
    return () => {
      unsubscribeWorkspace();
    };
  }, [openLocalWorkspace.ready]);

  return null;
}
