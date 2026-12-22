import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  GMAIL_LIMITS,
  type GmailAccountReference,
  type GmailAgentsInput,
  type GmailConnectInput,
} from "@marion/contracts/ipc";
import { gmailAppPassword } from "../../backend/gmail/gmail-service";
import { isObject, requireString } from "./validation";

export function parseGmailConnectInput(value: unknown): GmailConnectInput {
  if (!isObject(value)) throw new Error("Invalid Gmail connect input.");
  const appPassword = gmailAppPassword(requireString(value.appPassword, "appPassword", GMAIL_LIMITS.appPassword));
  return { address: requireString(value.address, "address", GMAIL_LIMITS.address).trim(), appPassword };
}

export function parseGmailAccountReference(value: unknown): GmailAccountReference {
  if (!isObject(value)) throw new Error("Invalid Gmail account reference.");
  return { accountId: requireString(value.accountId, "accountId", INPUT_LIMITS.identifier) };
}

export function parseGmailAgentsInput(value: unknown): GmailAgentsInput {
  if (!isObject(value) || !Array.isArray(value.agentIds) || value.agentIds.length > GMAIL_LIMITS.agents)
    throw new Error("Invalid Gmail agents input.");
  return { agentIds: value.agentIds.map((agentId) => requireString(agentId, "agentId", INPUT_LIMITS.identifier)) };
}
