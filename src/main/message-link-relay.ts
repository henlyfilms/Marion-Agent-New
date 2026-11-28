import { withMarionSource } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";

export function openHttpLink(url: string, openExternal: (url: string) => Promise<void>): Promise<void> {
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    throw new Error(sourceText("error.app.externalLinkProtocol"));
  return openExternal(parsed.toString());
}

export function openMessageLink(url: string, openExternal: (url: string) => Promise<void>): Promise<void> {
  return openHttpLink(url, (address) => openExternal(withMarionSource(address)));
}
