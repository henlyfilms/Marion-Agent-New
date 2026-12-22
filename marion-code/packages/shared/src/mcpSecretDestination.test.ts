import type { McpServerTransport } from "@marion-code/contracts";
import { describe, expect, it } from "vite-plus/test";

import { movedMcpSecrets } from "./mcpSecretDestination.ts";

const server = (
  url: string,
  oauth: { readonly issuer?: string; readonly tokenEndpoint?: string } = {},
): McpServerTransport => ({
  type: "http",
  url,
  headers: [],
  oauth: { clientId: "client", ...oauth },
});

const URL_A = "https://a.example/mcp";
const URL_B = "https://b.example/mcp";
const ISSUER = "https://sign-in.example";
const TOKENS = "https://tokens.example/token";

describe("movedMcpSecrets", () => {
  it.each([
    ["the same address", server(URL_A), server("https://A.example:443/mcp/"), false, false],
    [
      "another query",
      server(`${URL_A}?project=a`),
      server(`${URL_A}?project=a&read_only=true#top`),
      false,
      false,
    ],
    ["another path", server(URL_A), server("https://a.example/other"), true, false],
    [
      "sign-in addresses of the same server, written out",
      server(URL_A),
      server(URL_A, { issuer: "https://a.example", tokenEndpoint: "https://a.example/token" }),
      false,
      false,
    ],
    [
      "a removed token endpoint of another host",
      server(URL_A, { issuer: ISSUER, tokenEndpoint: TOKENS }),
      server(URL_A, { issuer: ISSUER }),
      false,
      true,
    ],
    [
      "another tenant of one sign-in host",
      server(URL_A, { issuer: `${ISSUER}/one` }),
      server(URL_A, { issuer: `${ISSUER}/two` }),
      false,
      true,
    ],
    ["another address", server(URL_A), server(URL_B), true, true],
    [
      "another address with the same issuer",
      server(URL_A, { issuer: ISSUER }),
      server(URL_B, { issuer: ISSUER }),
      true,
      false,
    ],
    ["another issuer", server(URL_A), server(URL_A, { issuer: ISSUER }), false, true],
    [
      "another token endpoint",
      server(URL_A),
      server(URL_A, { tokenEndpoint: TOKENS }),
      false,
      true,
    ],
    [
      "another kind of server",
      { type: "stdio", command: "mcp", args: [], env: [] } satisfies McpServerTransport,
      server(URL_A),
      false,
      false,
    ],
  ] as const)("compares %s", (_name, previous, next, headers, clientSecret) => {
    expect(movedMcpSecrets(previous, next)).toEqual({ headers, clientSecret });
  });
});
