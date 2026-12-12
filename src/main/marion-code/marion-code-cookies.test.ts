import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { marionCodeSessionCookieName, staleMarionCodeCookies } from "./marion-code-cookies";

const token = "a".repeat(64);
const url = `http://127.0.0.1:63911/?embedded=marion-agent#token=${token}`;
const current = `mc_dev_session_${createHash("sha256").update(token).digest("hex")}`;

describe("Marion Code sign-in cookies", () => {
  it("names the cookie of the running server from its token", () => {
    expect(marionCodeSessionCookieName(url)).toBe(current);
    expect(marionCodeSessionCookieName("http://127.0.0.1:63911/")).toBeNull();
    expect(marionCodeSessionCookieName("not a url")).toBeNull();
  });

  it("removes only old Marion Code sign-in cookies", () => {
    const cookies = [
      { name: current },
      { name: "mc_dev_session_old1" },
      { name: "mc_dev_session_old2" },
      { name: "other_local_app_session" },
    ];
    expect(staleMarionCodeCookies(cookies, current).map((cookie) => cookie.name)).toEqual([
      "mc_dev_session_old1",
      "mc_dev_session_old2",
    ]);
  });
});
