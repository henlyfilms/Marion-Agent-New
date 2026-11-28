import { describe, expect, it } from "vitest";
import { composioCall, composioSlugCall, isComposioTool } from "./composio-gate";
import { claudeToolOwnerApproval, requiresOwnerApproval } from "./owner-approval-rules";

describe("composioSlugCall", () => {
  it.each([
    "GMAIL_FETCH_EMAILS",
    "GITHUB_LIST_REPOSITORIES",
    "GOOGLECALENDAR_FIND_EVENT",
    "NOTION_SEARCH_NOTION_PAGE",
    "SLACK_GET_CHANNEL_HISTORY",
  ])("lets the read tool %s run", (slug) => {
    expect(composioSlugCall(slug)).toBe("read");
  });

  it.each([
    "GMAIL_SEND_EMAIL",
    "GMAIL_CREATE_EMAIL_DRAFT",
    "GITHUB_CREATE_AN_ISSUE",
    "GOOGLECALENDAR_DELETE_EVENT",
    "SLACK_CHAT_POST_MESSAGE",
    "NOTION_UPDATE_PAGE",
    "GMAIL_GET_AND_ARCHIVE",
    "HUBSPOT_SYNC_CONTACTS",
  ])("gates the write tool %s", (slug) => {
    expect(composioSlugCall(slug)).toBe("write");
  });

  it("gates a slug that it cannot read", () => {
    expect(composioSlugCall("GMAIL")).toBe("unreadable");
  });
});

describe("composioCall", () => {
  it("lets search and schema meta tools run", () => {
    expect(composioCall("COMPOSIO_SEARCH_TOOLS", { queries: ["mail"] })).toBe("read");
    expect(composioCall("COMPOSIO_GET_TOOL_SCHEMAS", {})).toBe("read");
  });

  it("reads each tool of a multi execute call", () => {
    expect(
      composioCall("COMPOSIO_MULTI_EXECUTE_TOOL", {
        tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }, { tool_slug: "GITHUB_LIST_ISSUES" }],
      }),
    ).toBe("read");
    expect(
      composioCall("COMPOSIO_MULTI_EXECUTE_TOOL", {
        tools: [{ tool_slug: "GMAIL_FETCH_EMAILS" }, { tool_slug: "GMAIL_SEND_EMAIL" }],
      }),
    ).toBe("write");
  });

  it.each([
    ["no arguments", undefined],
    ["text arguments", "send it"],
    ["no tools", { tools: [] }],
    ["a tool without a slug", { tools: [{ arguments: {} }] }],
    ["a slug of one word", { tools: [{ tool_slug: "GMAIL" }] }],
  ])("fails closed for a meta call with %s", (_name, input) => {
    expect(composioCall("COMPOSIO_MULTI_EXECUTE_TOOL", input)).toBe("unreadable");
  });

  it("gates unknown and code-running meta tools", () => {
    expect(composioCall("COMPOSIO_REMOTE_WORKBENCH", { code: "print(1)" })).toBe("write");
    expect(composioCall("COMPOSIO_MANAGE_CONNECTIONS", { toolkits: ["gmail"] })).toBe("write");
  });
});

describe("Composio in the owner approval rules", () => {
  it("finds Composio by server name or tool name", () => {
    expect(isComposioTool("mcp__composio", "GMAIL_SEND_EMAIL")).toBe(true);
    expect(isComposioTool("mcp__openbot_composio", "GMAIL_SEND_EMAIL")).toBe(true);
    expect(isComposioTool(null, "COMPOSIO_SEARCH_TOOLS")).toBe(true);
    expect(isComposioTool("mcp__notion", "search")).toBe(false);
  });

  it("asks the owner for a Composio write from Claude", () => {
    expect(claudeToolOwnerApproval("mcp__composio__GMAIL_FETCH_EMAILS", {})).toBeNull();
    expect(claudeToolOwnerApproval("mcp__composio__GITHUB_CREATE_AN_ISSUE", { title: "x" })).toBe("connected-app");
    expect(claudeToolOwnerApproval("mcp__composio__COMPOSIO_MULTI_EXECUTE_TOOL", { tools: "x" })).toBe("unreadable");
  });

  it("asks the owner for a Composio write from Codex under the openbot_ server name", () => {
    expect(requiresOwnerApproval("GMAIL_SEND_EMAIL", {}, {}, "openbot_composio")).toBe("connected-app");
    expect(requiresOwnerApproval("GMAIL_FETCH_EMAILS", {}, {}, "openbot_composio")).toBeNull();
    expect(
      requiresOwnerApproval(
        "COMPOSIO_MULTI_EXECUTE_TOOL",
        { tools: [{ tool_slug: "SLACK_CHAT_POST_MESSAGE" }] },
        {},
        "openbot_composio",
      ),
    ).toBe("connected-app");
  });

  it("keeps the rules for OpenBot tools", () => {
    expect(requiresOwnerApproval("delete_agent", {}, {}, "openbot")).toBe("deletion");
    expect(requiresOwnerApproval("list_agents", {}, {}, "openbot")).toBeNull();
  });
});
