import { createHash } from "node:crypto";
import type { Session } from "electron";

const SESSION_COOKIE_PREFIX = "mc_dev_session_";
const LOOPBACK_HOST = "127.0.0.1";

export function marionCodeTokenCookieName(token: string): string {
  return `${SESSION_COOKIE_PREFIX}${createHash("sha256").update(token).digest("hex")}`;
}

export function marionCodeSessionCookieName(embeddedUrl: string): string | null {
  try {
    const token = new URLSearchParams(new URL(embeddedUrl).hash.replace(/^#/, "")).get("token");
    if (!token) return null;
    return marionCodeTokenCookieName(token);
  } catch {
    return null;
  }
}

export function staleMarionCodeCookies<T extends { readonly name: string }>(
  cookies: readonly T[],
  currentName: string | null,
): T[] {
  return cookies.filter((cookie) => cookie.name.startsWith(SESSION_COOKIE_PREFIX) && cookie.name !== currentName);
}

export async function removeStaleMarionCodeCookies(session: Session, embeddedUrl: string): Promise<number> {
  const currentName = marionCodeSessionCookieName(embeddedUrl);
  if (!currentName) return 0;
  const cookies = await session.cookies.get({ domain: LOOPBACK_HOST });
  const stale = staleMarionCodeCookies(cookies, currentName);
  await Promise.all(
    stale.map((cookie) => session.cookies.remove(`http://${LOOPBACK_HOST}${cookie.path ?? "/"}`, cookie.name)),
  );
  return stale.length;
}
