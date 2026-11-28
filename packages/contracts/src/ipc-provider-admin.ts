import { isAgentProvider } from "./agent-providers";
import {
  isProviderAccountId,
  PROVIDER_USAGE_RESET_OUTCOMES,
  type ProviderAccountCodeLoginStart,
  type ProviderAccountCodeLoginStatus,
  type ProviderCodeLoginStart,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
} from "./ipc-agent-status";
import { isNullableBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isHttpsUrl, isNumber, isOneOf, isString } from "./runtime-values";
import { PROVIDER_ACCOUNTS_MESSAGE_LIMIT } from "./team-protocol/provider-accounts-v1";

function decodeProviderCodeLoginStart(value: unknown): ProviderCodeLoginStart {
  if (!isDynamicRecord(value)) throw new Error("Invalid code login.");
  if (value.kind === "connected") return { kind: "connected" };
  if (!isHttpsUrl(value.verificationUrl) || !isNumber(value.expiresAt)) throw new Error("Invalid code login.");
  if (value.kind === "paste" || value.kind === "link")
    return { kind: value.kind, verificationUrl: value.verificationUrl, expiresAt: value.expiresAt };
  if (
    value.kind !== "code" ||
    !isString(value.userCode) ||
    (value.verificationUrlComplete !== undefined && !isHttpsUrl(value.verificationUrlComplete))
  )
    throw new Error("Invalid code login.");
  return {
    kind: "code",
    userCode: value.userCode,
    verificationUrl: value.verificationUrl,
    ...(value.verificationUrlComplete === undefined ? {} : { verificationUrlComplete: value.verificationUrlComplete }),
    expiresAt: value.expiresAt,
  };
}

export function decodeProviderAccountCodeLoginStart(value: unknown): ProviderAccountCodeLoginStart {
  if (!isDynamicRecord(value) || !isProviderAccountId(value.accountId)) throw new Error("Invalid code login.");
  return { accountId: value.accountId, start: decodeProviderCodeLoginStart(value.start) };
}

export function decodeProviderAccountCodeLoginStatus(value: unknown): ProviderAccountCodeLoginStatus {
  const invalid = () => new Error("Invalid sign-in response.");
  if (!isDynamicRecord(value)) throw invalid();
  if (value.result === null) return { result: null };
  if (!isDynamicRecord(value.result) || !isNullableBoundedString(value.result.error, PROVIDER_ACCOUNTS_MESSAGE_LIMIT))
    throw invalid();
  return { result: { error: value.result.error } };
}

export function decodeProviderUsageResets(value: unknown): ProviderUsageResets[] {
  const invalid = () => new Error("Invalid provider usage resets.");
  if (!Array.isArray(value)) throw invalid();
  return value.flatMap((row: unknown) => {
    if (
      !isDynamicRecord(row) ||
      !isProviderAccountId(row.accountId) ||
      !isNumber(row.available) ||
      !Number.isInteger(row.available) ||
      row.available < 0
    )
      throw invalid();
    return isAgentProvider(row.provider)
      ? [{ provider: row.provider, accountId: row.accountId, available: row.available }]
      : [];
  });
}

export function decodeProviderUsageResetOutcome(value: unknown): ProviderUsageResetOutcome {
  if (!isOneOf(PROVIDER_USAGE_RESET_OUTCOMES, value)) throw new Error("Invalid provider usage reset.");
  return value;
}
