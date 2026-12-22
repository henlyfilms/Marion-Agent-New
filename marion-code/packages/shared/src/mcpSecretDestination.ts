import type { McpServerTransport } from "@marion-code/contracts";

export function secretDestination(url: unknown): unknown {
  if (typeof url !== "string" || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.href;
}

function originOf(url: string): string {
  return URL.canParse(url) ? new URL(url).origin : url;
}

function serverAddress(url: string): unknown {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return secretDestination(parsed.href);
}

function signInMoved(
  from: string | undefined,
  to: string | undefined,
  fromDefault: string,
  toDefault: string,
): boolean {
  if (from !== undefined && to !== undefined) {
    return secretDestination(from) !== secretDestination(to);
  }
  return originOf(from ?? fromDefault) !== originOf(to ?? toDefault);
}

export interface MovedMcpSecrets {
  readonly headers: boolean;
  readonly clientSecret: boolean;
}

export function movedMcpSecrets(
  previous: McpServerTransport | undefined,
  next: McpServerTransport,
): MovedMcpSecrets {
  if (previous?.type !== "http" || next.type !== "http") {
    return { headers: false, clientSecret: false };
  }
  return {
    headers: serverAddress(previous.url) !== serverAddress(next.url),
    clientSecret:
      signInMoved(previous.oauth?.issuer, next.oauth?.issuer, previous.url, next.url) ||
      signInMoved(
        previous.oauth?.tokenEndpoint,
        next.oauth?.tokenEndpoint,
        previous.oauth?.issuer ?? previous.url,
        next.oauth?.issuer ?? next.url,
      ),
  };
}
