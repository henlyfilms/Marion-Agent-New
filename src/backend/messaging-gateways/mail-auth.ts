const GMAIL_HOST = /(^|\.)(gmail|googlemail)\.com$/u;
const GMAIL_AUTH_SERVER = "mx.google.com";

export function mailAuthServer(configured: string, imapHost: string): string {
  const named = configured.trim().toLowerCase();
  if (named) return named;
  const host = imapHost.trim().toLowerCase();
  return GMAIL_HOST.test(host) ? GMAIL_AUTH_SERVER : host;
}

function withoutComments(text: string): string {
  let depth = 0;
  let plain = "";
  for (const char of text) {
    if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) plain += char;
  }
  return plain;
}

export function authenticationResults(headerText: string): string[] {
  const unfolded = headerText.replace(/\r?\n[ \t]+/gu, " ");
  return unfolded
    .split(/\r?\n/u)
    .filter((line) => /^authentication-results\s*:/iu.test(line))
    .map((line) => line.slice(line.indexOf(":") + 1).trim());
}

function domainOf(value: string): string {
  const address = value.trim().toLowerCase().replace(/^<|>$/gu, "");
  return address.slice(address.lastIndexOf("@") + 1);
}

function aligned(domain: string, fromDomain: string): boolean {
  return (
    domain !== "" && (domain === fromDomain || fromDomain.endsWith(`.${domain}`) || domain.endsWith(`.${fromDomain}`))
  );
}

export function mailSenderVerified(headerText: string, fromAddress: string, authServer: string): boolean {
  const top = authenticationResults(headerText)[0];
  if (top === undefined) return false;
  const [identity = "", ...results] = withoutComments(top).split(";");
  const server = identity.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  if (server === "" || server !== authServer.trim().toLowerCase()) return false;
  const fromDomain = domainOf(fromAddress);
  if (fromDomain === "") return false;
  return results.some((result) => {
    const words = result.trim().split(/\s+/u);
    const [method, verdict] = (words[0] ?? "").toLowerCase().split("=");
    if (verdict !== "pass") return false;
    const property = (name: string) =>
      words
        .slice(1)
        .find((word) => word.toLowerCase().startsWith(`${name}=`))
        ?.slice(name.length + 1) ?? "";
    if (method === "dmarc") return domainOf(property("header.from")) === fromDomain;
    if (method === "dkim") return aligned(domainOf(property("header.d") || property("header.i")), fromDomain);
    if (method === "spf") return aligned(domainOf(property("smtp.mailfrom")), fromDomain);
    return false;
  });
}
