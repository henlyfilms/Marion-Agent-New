import type { PreparedConnection } from "@marion-code/client-runtime/connection";
import type { EnvironmentId } from "@marion-code/contracts";
import { isLoopbackHost } from "@marion-code/shared/preview";
import { isClaudeSignInPort, isCodexSignInPort } from "@marion-code/shared/providerSignInPorts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { environmentCatalog } from "../../connection/catalog";
import { getSshBridge } from "../../connection/sshBridge";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentPresentations } from "../../state/presentation";
import { primaryEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { readPreparedConnection } from "../../state/session";

/**
 * Whether the server runs on this client's machine. An SSH tunnel also gives a loopback URL, but
 * only for the forwarded API port, so the provider's callback port on the remote stays unreachable.
 */
export const isLocalConnection = (connection: PreparedConnection | null) =>
  connection !== null &&
  connection.target._tag !== "SshConnectionTarget" &&
  isLoopbackHost(new URL(connection.httpBaseUrl).hostname);

const isLocalEnvironment = (environmentId: EnvironmentId) =>
  isLocalConnection(readPreparedConnection(environmentId));

/**
 * Where a provider's sign-in should send its callback: `server` when this client runs on the
 * server's own machine, so the vendor's page can reach the server's localhost, and `client`
 * otherwise. Read when the sign-in starts, not at render, because a Set up can start a sign-in
 * minutes after the click once an install finishes.
 */
export function readProviderAuthCallbackMode(environmentId: EnvironmentId): "server" | "client" {
  return isLocalEnvironment(environmentId) || readSignInCarrier(environmentId) !== null
    ? "server"
    : "client";
}

/** Set when this window can carry a sign-in's answer to that computer through SSH. */
export function readSignInCarrier(environmentId: EnvironmentId) {
  const carry = getSshBridge()?.carrySignInReturn;
  if (carry === undefined) return null;
  const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const profile = entry === undefined ? null : Option.getOrNull(entry.profile);
  return profile?._tag === "SshConnectionProfile"
    ? (port: number) => carry(profile.target, port)
    : null;
}

/** The sign-in pages that `claude auth login` and `codex app-server` make, and where they answer. */
const KNOWN_SIGN_INS = [
  {
    hosts: ["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"],
    pages: ["/oauth/authorize", "/cai/oauth/authorize"],
    answersTo: "/callback",
    isPort: isClaudeSignInPort,
  },
  {
    hosts: ["auth.openai.com"],
    pages: ["/oauth/authorize"],
    answersTo: "/auth/callback",
    isPort: isCodexSignInPort,
  },
];

/**
 * The port on `localhost` that a sign-in page answers to, if it has one. The other computer sends
 * the link, so only a known page with a known answer counts: that computer must not choose what
 * opens on this Mac, or which port of this Mac leads to it.
 */
export function signInReturnPort(url: string): number | null {
  const page = URL.parse(url);
  if (page?.protocol !== "https:" || page.port !== "" || page.username || page.password)
    return null;
  const known = KNOWN_SIGN_INS.find((signIn) => signIn.hosts.includes(page.hostname));
  const redirects = page.searchParams.getAll("redirect_uri");
  if (!known?.pages.includes(page.pathname) || redirects.length !== 1) return null;
  const answer = URL.parse(redirects[0]!);
  if (answer?.protocol !== "http:" || !isLoopbackHost(answer.hostname)) return null;
  const port = Number(answer.port);
  return answer.pathname === known.answersTo && known.isPort(port) ? port : null;
}

/** The answer of a sign-in page has no way to that computer, so the page must not open. */
export class SignInReturnError extends Schema.TaggedError<SignInReturnError>()(
  "SignInReturnError",
  { cause: Schema.Defect() },
) {}

export const isSignInReturnError = Schema.is(SignInReturnError);

/**
 * Set when a known sign-in page needs a way back to that computer first. Run it before the page
 * opens. Only a page with one may open without a click.
 */
export function signInPreparation(environmentId: EnvironmentId, url: string) {
  const port = signInReturnPort(url);
  const carry = port === null ? null : readSignInCarrier(environmentId);
  return port === null || carry === null
    ? null
    : () =>
        carry(port).catch((cause: unknown) => {
          throw new SignInReturnError({ cause });
        });
}

// A loopback server can receive the provider's callback itself, unless the
// desktop shell offers to catch it on the client.
export const prefersClientCallback = (local: boolean) =>
  !local || window.desktopBridge !== undefined;

/**
 * How a ChatGPT account sign-in started now reaches the provider. The desktop shell catches that
 * callback itself, and a remote server can hand the sign-in to the primary environment.
 */
export function readChatGptSignInRouting(environmentId: EnvironmentId) {
  const local = isLocalEnvironment(environmentId);
  const clientCallback = prefersClientCallback(local);
  const primaryEnvironmentId = appAtomRegistry.get(primaryEnvironmentIdAtom);
  const primaryAuthEnvironmentId =
    !local &&
    primaryEnvironmentId !== null &&
    appAtomRegistry.get(environmentPresentations.presentationAtom(primaryEnvironmentId))?.connection
      .phase === "connected" &&
    isLocalEnvironment(primaryEnvironmentId) &&
    (window.desktopBridge !== undefined || isLoopbackHost(window.location.hostname))
      ? primaryEnvironmentId
      : null;
  return {
    clientCallback,
    remoteWeb: clientCallback && !window.desktopBridge,
    primaryAuthEnvironmentId,
  };
}
