const GMAIL_HOST = /(^|\.)(gmail|googlemail)\.com$/u;
const GMAIL_AUTH_SERVER = "mx.google.com";
const DMARC_FAIL = /(?:^|[\s;)])dmarc\s*=\s*"?fail/iu;

export function mailAuthServer(configured: string, imapHost: string): string {
  const named = configured.trim().toLowerCase();
  if (named) return named;
  const host = imapHost.trim().toLowerCase();
  return GMAIL_HOST.test(host) ? GMAIL_AUTH_SERVER : host;
}

function resultWords(text: string): string[][] | null {
  const results: string[][] = [[]];
  let word = "";
  let depth = 0;
  let quoted = false;
  const endWord = () => {
    if (word !== "") results.at(-1)?.push(word);
    word = "";
  };
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at] ?? "";
    if (char === "\\" && (quoted || depth > 0)) at += 1;
    else if (char === '"') quoted = !quoted;
    else if (quoted) word += depth === 0 ? char : "";
    else if (char === "(") depth += 1;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if (depth > 0) continue;
    else if (char === ";") {
      endWord();
      results.push([]);
    } else if (/\s/u.test(char)) endWord();
    else word += char;
  }
  endWord();
  return quoted || depth > 0 ? null : results;
}

function authenticationResults(headerText: string): string[] {
  const unfolded = headerText.replace(/\r?\n[ \t]+/gu, " ");
  return unfolded
    .split(/\r?\n/u)
    .filter((line) => /^authentication-results\s*:/iu.test(line))
    .map((line) => line.slice(line.indexOf(":") + 1).trim());
}

export function resultsAboveSender(headerText: string): boolean {
  const names = headerText.split(/\r?\n/u).map((line) => /^([^\s:]+)\s*:/u.exec(line)?.[1]?.toLowerCase());
  const results = names.indexOf("authentication-results");
  return results >= 0 && !names.slice(0, results).some((name) => name === "from" || name === "subject");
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

interface PassedCheck {
  method: string;
  property: (name: string) => string;
}

function passedChecks(headerText: string, authServer: string): PassedCheck[] {
  const top = authenticationResults(headerText)[0];
  if (top === undefined || DMARC_FAIL.test(top)) return [];
  const [identity = [], ...results] = resultWords(top) ?? [];
  const server = identity[0]?.toLowerCase() ?? "";
  if (server === "" || server !== authServer.trim().toLowerCase()) return [];
  return results.flatMap((words) => {
    const [method = "", verdict] = (words[0] ?? "").toLowerCase().split("=");
    if (verdict !== "pass") return [];
    const property = (name: string) =>
      words
        .slice(1)
        .find((word) => word.toLowerCase().startsWith(`${name}=`))
        ?.slice(name.length + 1) ?? "";
    return [{ method, property }];
  });
}

export function dmarcPassed(headerText: string, fromAddress: string, authServer: string): boolean {
  const fromDomain = domainOf(fromAddress);
  return passedChecks(headerText, authServer).some(({ method, property }) => {
    if (method !== "dmarc") return false;
    const checked = domainOf(property("header.from"));
    return checked.includes(".") && (checked === fromDomain || fromDomain.endsWith(`.${checked}`));
  });
}

export function mailSenderVerified(headerText: string, fromAddress: string, authServer: string): boolean {
  const fromDomain = domainOf(fromAddress);
  if (fromDomain === "") return false;
  return passedChecks(headerText, authServer).some(({ method, property }) => {
    if (method === "dmarc") return domainOf(property("header.from")) === fromDomain;
    if (method === "dkim") return aligned(domainOf(property("header.d") || property("header.i")), fromDomain);
    if (method === "spf") return aligned(domainOf(property("smtp.mailfrom")), fromDomain);
    return false;
  });
}
