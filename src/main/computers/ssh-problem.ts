import { sourceText } from "@marion/i18n/source";
import { SshFailure } from "./ssh";

const KNOWN_PROBLEMS = [
  [
    /host key verification failed|host identification has changed|host key is known/iu,
    "error.connector.computerHostKey",
  ],
  [/permission denied|too many authentication failures/iu, "error.connector.computerSignInRefused"],
  [
    /could not resolve|connection refused|no route to host|network is unreachable|host is down|connect to host|connection closed|connection reset/iu,
    "error.connector.computerOffline",
  ],
  [/in time|timed out|timeout/iu, "error.connector.computerTimeout"],
] as const;

export function computerProblem(error: unknown, name: string): string {
  const message = error instanceof Error ? error.message : "";
  const notSupported = sourceText("error.connector.computerNotSupported");
  if (message === notSupported) return notSupported;
  const known = error instanceof SshFailure ? KNOWN_PROBLEMS.find(([pattern]) => pattern.test(message)) : undefined;
  return sourceText(known?.[1] ?? "error.connector.computerInstallFailed", { name });
}
