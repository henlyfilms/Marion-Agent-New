import { Effect, Result } from "effect";
import type { GmailFailure } from "../../backend/gmail/gmail-failure";
import type { GmailService } from "../../backend/gmail/gmail-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { parseGmailAccountReference, parseGmailAgentsInput, parseGmailConnectInput } from "./gmail-connector-inputs";

export interface GmailConnectorIpcDependencies {
  gmail: GmailService;
}

async function runGmail<A>(operation: Effect.Effect<A, GmailFailure>): Promise<A> {
  const result = await Effect.runPromise(Effect.result(operation));
  if (Result.isFailure(result)) throw new Error(result.failure.message);
  return result.success;
}

export function gmailConnectorIpcHandlers({
  gmail,
}: GmailConnectorIpcDependencies): Pick<IpcGroupHandlers, "gmailConnector"> {
  return {
    gmailConnector: {
      status: handler(() => gmail.status()),
      connect: payloadHandler(parseGmailConnectInput, (input) => runGmail(gmail.connect(input))),
      disconnect: payloadHandler(parseGmailAccountReference, ({ accountId }) => runGmail(gmail.disconnect(accountId))),
      check: payloadHandler(parseGmailAccountReference, ({ accountId }) => runGmail(gmail.check(accountId))),
      setAgents: payloadHandler(parseGmailAgentsInput, (input) => runGmail(gmail.setAgents(input))),
    },
  };
}
