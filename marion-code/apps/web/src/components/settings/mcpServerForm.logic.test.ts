import type { McpServerConfig } from "@marion-code/contracts";
import { describe, expect, it } from "vite-plus/test";

import { configOf, draftOf, draftProblem } from "./mcpServerForm.logic";

const saved: McpServerConfig = {
  enabled: false,
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    oauth: { clientId: "t3" },
  },
};

describe("MCP server form", () => {
  it("keeps a saved secret, moves it on a rename, and keeps what the form doesn't edit", () => {
    const draft = draftOf("tracker", saved.transport);
    expect(configOf(draft, saved)).toEqual(saved);

    const renamed = {
      ...draft,
      variables: draft.variables.map((variable) => ({ ...variable, name: "X-Api-Key" })),
    };
    expect(configOf(renamed, saved).transport).toMatchObject({
      headers: [
        {
          name: "X-Api-Key",
          valueRedacted: true,
          storedAs: { server: "tracker", variable: "Authorization" },
        },
      ],
    });
  });

  it("keeps arguments exactly unless they're edited", () => {
    const args = ["--label", "", "two\nlines"];
    const draft = draftOf("notes", { type: "stdio", command: "notes-mcp", args, env: [] });
    expect(configOf(draft).transport).toMatchObject({ args });
    expect(configOf({ ...draft, args: "--label\nnew" }).transport).toMatchObject({
      args: ["--label", "new"],
    });
  });

  it("saves a registered OAuth client, keeping its saved secret", () => {
    const withClient: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        headers: [],
        oauth: {
          clientId: "1234.apps.googleusercontent.com",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    expect(configOf(draftOf("gmail", withClient.transport), withClient)).toEqual(withClient);
    const cleared = draftOf("gmail", withClient.transport);
    expect(
      configOf({ ...cleared, oauth: { ...cleared.oauth, manual: false } }).transport,
    ).not.toHaveProperty("oauth");
  });

  it("asks for each saved secret again when its address changes", () => {
    const withSecrets: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://tracker.example/mcp",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        oauth: {
          clientId: "client",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    const names = new Set<string>();
    const draft = draftOf("tracker", withSecrets.transport);
    expect(draftProblem(draft, names, withSecrets)).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://tracker.example/mcp/" }, names, withSecrets),
    ).toBeUndefined();

    const moved = { ...draft, url: "https://elsewhere.example/mcp" };
    expect(draftProblem(moved, names, withSecrets)).toEqual({
      field: "clientSecret",
      reason: "moved",
    });
    const withoutClientSecret = { ...moved, oauth: { ...moved.oauth, secretSaved: false } };
    expect(draftProblem(withoutClientSecret, names, withSecrets)).toEqual({
      field: "variable",
      id: draft.variables[0]?.id,
      reason: "moved",
    });
    const typed = {
      ...moved,
      variables: moved.variables.map((variable) => ({ ...variable, value: "new" })),
      oauth: { ...moved.oauth, clientSecret: "new" },
    };
    expect(draftProblem(typed, names, withSecrets)).toBeUndefined();
    expect(configOf(typed, withSecrets).transport).toMatchObject({
      headers: [{ value: "new", sensitive: true }],
      oauth: { clientSecret: { value: "new", sensitive: true } },
    });

    expect(
      draftProblem(
        { ...draft, oauth: { ...draft.oauth, tokenEndpoint: "https://tokens.example/token" } },
        names,
        withSecrets,
      ),
    ).toEqual({ field: "clientSecret", reason: "moved" });
  });

  it("asks for a value an import left behind", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "Authorization", value: "", sensitive: true }],
    });
    expect(draftProblem(draft, new Set())).toMatchObject({ field: "variable", reason: "value" });
  });

  it("accepts a URL that comes from an environment variable", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "${MCP_URL:-https://tracker.example/mcp}",
      headers: [],
    });
    expect(draftProblem(draft, new Set())).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.${MCP_DOMAIN}:${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.1${MCP_DOMAIN}:8${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "tracker.example/mcp?token=${MCP_TOKEN}" }, new Set()),
    ).toMatchObject({ field: "url", reason: "invalid" });
  });
});
