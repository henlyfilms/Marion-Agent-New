import { isDynamicRecord, isOneOf } from "../runtime-values";
import { mapBrowserTakeoverRequests } from "./browser-secret-v1";
import type { TeamProtocolV4BaseJsonValue } from "./v4-base";

export const BROWSER_SIGN_IN_CAPABILITY = "browser-sign-in";

const TAKEOVER_REASONS = ["sign-in-blocked"] as const;
const SAME_SITE = ["unspecified", "no_restriction", "lax", "strict"] as const;

export type BrowserSignInCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: (typeof SAME_SITE)[number];
  expirationDate: number | null;
};

const COOKIE_DOMAIN = /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/u;

export function browserSignInCookieFitsHost(cookieDomain: string, host: string): boolean {
  const domain = cookieDomain.replace(/^\./u, "").toLowerCase();
  const page = host.toLowerCase();
  if (!COOKIE_DOMAIN.test(domain) || !page) return false;
  return domain === page || (domain.includes(".") && page.endsWith(`.${domain}`)) || domain.endsWith(`.${page}`);
}

export function restoreBrowserTakeoverReason(
  projected: TeamProtocolV4BaseJsonValue,
  source: unknown,
): TeamProtocolV4BaseJsonValue {
  return mapBrowserTakeoverRequests(projected, source, (target, request) => {
    if (!isDynamicRecord(target) || !isDynamicRecord(request) || request.reason === undefined) return target;
    if (!isOneOf(TAKEOVER_REASONS, request.reason)) throw new Error("Invalid browser takeover reason.");
    return { ...target, reason: request.reason };
  });
}
