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
