import { describe, expect, it } from "vite-plus/test";

import { signInReturnPort } from "./providerSignInRouting";

const claude = "https://claude.com/cai/oauth/authorize";
const codex = "https://auth.openai.com/oauth/authorize";
const page = (address: string, redirect: string) =>
  `${address}?code=true&redirect_uri=${encodeURIComponent(redirect)}&state=s`;

describe("signInReturnPort", () => {
  it.each([
    [claude, "http://localhost:44389/callback", 44_389],
    ["https://claude.ai/oauth/authorize", "http://localhost:32768/callback", 32_768],
    ["https://platform.claude.com/oauth/authorize", "http://localhost:60999/callback", 60_999],
    ["https://console.anthropic.com/oauth/authorize", "http://127.0.0.1:40123/callback", 40_123],
    [codex, "http://localhost:1455/auth/callback", 1455],
    [codex, "http://127.0.0.1:1457/auth/callback", 1457],
  ])("finds the port that %s answers to", (address, redirect, port) => {
    expect(signInReturnPort(page(address, redirect))).toBe(port);
  });

  it.each([
    ["an answer on a website", claude, "https://platform.claude.com/oauth/code/callback"],
    ["an answer on another computer", codex, "http://example.com:1455/auth/callback"],
    ["a port that other programs use", claude, "http://localhost:5432/callback"],
    ["no port", claude, "http://localhost/callback"],
    ["the port of another provider", claude, "http://localhost:1455/callback"],
    ["a free port for Codex", codex, "http://localhost:44389/auth/callback"],
    ["another callback path", claude, "http://localhost:44389/admin"],
    ["the callback path of another provider", codex, "http://localhost:1455/callback"],
    ["another site", "https://example.com/oauth/authorize", "http://localhost:44389/callback"],
    [
      "a look-alike site",
      "https://claude.ai.evil.test/oauth/authorize",
      "http://localhost:44389/callback",
    ],
    ["another subdomain", "https://x.claude.ai/oauth/authorize", "http://localhost:44389/callback"],
    ["another page of the site", "https://claude.ai/share/x", "http://localhost:44389/callback"],
    ["a page without https", "http://claude.ai/oauth/authorize", "http://localhost:44389/callback"],
    [
      "a page on another port",
      "https://claude.ai:8443/oauth/authorize",
      "http://localhost:44389/callback",
    ],
    [
      "a name before the site",
      "https://claude.ai@example.com/oauth/authorize",
      "http://localhost:44389/callback",
    ],
    ["another provider", "https://accounts.google.com/o/oauth2/auth", "http://127.0.0.1:46353/"],
  ])("carries nothing for %s", (_name, address, redirect) => {
    expect(signInReturnPort(page(address, redirect))).toBeNull();
  });

  it("carries nothing for a page with no answer or two answers", () => {
    expect(signInReturnPort("https://auth.openai.com/codex/device")).toBeNull();
    expect(
      signInReturnPort(
        `${page(claude, "http://localhost:44389/callback")}&redirect_uri=${encodeURIComponent("http://localhost:44390/callback")}`,
      ),
    ).toBeNull();
    expect(signInReturnPort("not a link")).toBeNull();
  });
});
