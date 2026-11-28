export const CLIENT_BROWSER_CAPABILITY = "client-browser-v1";

const CLIENT_BROWSER_EVENT = "client-browser-command";

export type ClientTab = { id: string; url: string; title: string; active: boolean };

export type ClientBrowserTarget = { ref: string } | { css: string } | { text: string } | { x: number; y: number };

export type ClientBrowserCommand =
  | { kind: "open"; url: string }
  | { kind: "navigate"; tabId: string; url: string }
  | { kind: "navigate"; tabId: string; direction: "back" | "forward" | "reload" }
  | { kind: "snapshot"; tabId: string }
  | { kind: "screenshot"; tabId: string }
  | { kind: "click"; tabId: string; target: ClientBrowserTarget }
  | { kind: "type"; tabId: string; target: ClientBrowserTarget; text: string; submit: boolean }
  | { kind: "press"; tabId: string; key: string }
  | { kind: "scroll"; tabId: string; deltaX: number; deltaY: number }
  | { kind: "wait_for"; tabId: string; text: string }
  | { kind: "wait_for"; tabId: string; ms: number }
  | { kind: "close_tab"; tabId: string };

export type ClientBrowserCommandEvent = {
  type: typeof CLIENT_BROWSER_EVENT;
  id: string;
  agentId: string;
  agentName: string;
  command: ClientBrowserCommand;
};

export type ClientBrowserResult = { text: string; image: string | null; tab: ClientTab | null };

export const CLIENT_BROWSER_FAILURE_CODES = ["denied", "not-shared", "not-found", "timeout", "failed"] as const;
export type ClientBrowserFailureCode = (typeof CLIENT_BROWSER_FAILURE_CODES)[number];
