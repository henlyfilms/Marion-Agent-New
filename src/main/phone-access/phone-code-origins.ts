export interface PhoneCodePorts {
  readonly dnsName: string | null;
  readonly phoneHttpsPort: number;
  readonly phoneLocalPort: number | null;
  readonly codeHttpsPort: number;
  readonly codeLocalPort: number | null;
}

export interface PhoneCodeSite {
  readonly codeOrigin: string;
  readonly phoneOrigin: string;
}

const LOOPBACK_NAMES = ["127.0.0.1", "localhost"] as const;

function hostOf(name: string, port: number): string {
  return `${name.toLowerCase()}:${port}`;
}

function sites(ports: PhoneCodePorts): readonly { phoneHost: string; codeHost: string; scheme: string }[] {
  const list: { phoneHost: string; codeHost: string; scheme: string }[] = [];
  if (ports.dnsName !== null && ports.dnsName.length > 0)
    list.push({
      phoneHost: hostOf(ports.dnsName, ports.phoneHttpsPort),
      codeHost: hostOf(ports.dnsName, ports.codeHttpsPort),
      scheme: "https",
    });
  const phoneLocal = ports.phoneLocalPort;
  const codeLocal = ports.codeLocalPort;
  if (phoneLocal !== null && codeLocal !== null)
    for (const name of LOOPBACK_NAMES)
      list.push({ phoneHost: hostOf(name, phoneLocal), codeHost: hostOf(name, codeLocal), scheme: "http" });
  return list;
}

export function forwardedHost(headers: {
  readonly host?: string | undefined;
  readonly "x-forwarded-host"?: string | string[] | undefined;
}): string | null {
  const forwarded = headers["x-forwarded-host"];
  const raw = typeof forwarded === "string" ? forwarded : Array.isArray(forwarded) ? forwarded[0] : headers.host;
  if (typeof raw !== "string") return null;
  const first = raw.split(",")[0]?.trim().toLowerCase() ?? "";
  return first.length > 0 ? first : null;
}

export function codeSiteForPhoneHost(ports: PhoneCodePorts, phoneHost: string | null): PhoneCodeSite | null {
  if (phoneHost === null) return null;
  const site = sites(ports).find((entry) => entry.phoneHost === phoneHost.toLowerCase());
  return site
    ? { codeOrigin: `${site.scheme}://${site.codeHost}`, phoneOrigin: `${site.scheme}://${site.phoneHost}` }
    : null;
}

export function codeSiteForCodeHost(ports: PhoneCodePorts, codeHost: string | null): PhoneCodeSite | null {
  if (codeHost === null) return null;
  const site = sites(ports).find((entry) => entry.codeHost === codeHost.toLowerCase());
  return site
    ? { codeOrigin: `${site.scheme}://${site.codeHost}`, phoneOrigin: `${site.scheme}://${site.phoneHost}` }
    : null;
}
