import { describe, expect, it } from "vite-plus/test";

import { signInReturnPort } from "./providerSignInRouting";

const page = (redirect: string) =>
  `https://claude.com/oauth/authorize?code=true&redirect_uri=${encodeURIComponent(redirect)}`;

describe("signInReturnPort", () => {
  it("finds the port that a sign-in page answers to", () => {
    expect(signInReturnPort(page("http://localhost:44389/callback"))).toBe(44_389);
    expect(signInReturnPort(page("http://127.0.0.1:1455/auth/callback"))).toBe(1455);
  });

  it("carries nothing for a page that answers elsewhere", () => {
    expect(signInReturnPort(page("https://platform.claude.com/oauth/code/callback"))).toBeNull();
    expect(signInReturnPort(page("http://example.com:1455/callback"))).toBeNull();
    expect(signInReturnPort(page("http://localhost:80/callback"))).toBeNull();
    expect(signInReturnPort("https://auth.openai.com/codex/device")).toBeNull();
    expect(signInReturnPort("not a link")).toBeNull();
  });
});
