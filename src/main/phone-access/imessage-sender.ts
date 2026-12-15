import { execFile } from "node:child_process";
import { Effect } from "effect";
import { type IMessageSender, PhoneAlertFailed } from "./phone-alerts";

const SEND_TIMEOUT_MS = 30_000;

const SEND_SCRIPT = [
  "on run argv",
  "set targetHandle to item 1 of argv",
  "set alertText to item 2 of argv",
  'tell application "Messages"',
  "set targetService to 1st account whose service type = iMessage",
  "send alertText to participant targetHandle of targetService",
  "end tell",
  "end run",
];

export function createIMessageSender(osascriptPath = "/usr/bin/osascript"): IMessageSender {
  return {
    send: (recipient, text) =>
      Effect.tryPromise({
        try: () =>
          new Promise<void>((resolveSend, reject) => {
            const args = SEND_SCRIPT.flatMap((line) => ["-e", line]);
            execFile(osascriptPath, [...args, recipient, text], { timeout: SEND_TIMEOUT_MS }, (error) => {
              if (error) reject(error);
              else resolveSend();
            });
          }),
        catch: (cause) => new PhoneAlertFailed({ cause }),
      }),
  };
}
