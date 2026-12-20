import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { GatewayHttpError, type GatewaySendResult, statusReason } from "./gateway-driver";
import { GATEWAY_SEND_ATTEMPTS, type GatewayClock, retryAfterMs } from "./gateway-timing";

const REQUEST_TIMEOUT_MS = 30_000;
const RATE_FALLBACK_MS = 5_000;

export interface GatewayJsonRequest {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: unknown;
  form?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface GatewayJsonResponse {
  status: number;
  body: DynamicRecord;
  retryAfter: string | null;
}

export async function requestJson(url: string, request: GatewayJsonRequest = {}): Promise<GatewayJsonResponse> {
  const timeout = AbortSignal.timeout(request.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const headers: Record<string, string> = { ...request.headers };
  let body: string | null = null;
  if (request.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(request.form).toString();
  } else if (request.body !== undefined) {
    headers["content-type"] = "application/json; charset=utf-8";
    body = JSON.stringify(request.body);
  }
  let response: Response;
  try {
    response = await fetch(url, { method: request.method ?? "POST", headers, body, signal, redirect: "error" });
  } catch {
    throw new GatewayHttpError("network");
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return {
    status: response.status,
    body: isDynamicRecord(parsed) ? parsed : {},
    retryAfter: response.headers.get("retry-after"),
  };
}

export function failureOf(response: GatewayJsonResponse, retryAfterSeconds?: unknown): GatewayHttpError {
  const reason = statusReason(response.status);
  if (reason !== "rate") return new GatewayHttpError(reason);
  return new GatewayHttpError("rate", retryAfterMs(retryAfterSeconds ?? response.retryAfter, RATE_FALLBACK_MS));
}

export async function sendWithRateRetry(
  clock: GatewayClock,
  signal: AbortSignal,
  attempt: () => Promise<void>,
): Promise<GatewaySendResult> {
  for (let tries = 1; ; tries += 1) {
    try {
      await attempt();
      return { sent: true };
    } catch (error) {
      if (!(error instanceof GatewayHttpError)) return { sent: false, reason: "network" };
      if (error.reason !== "rate" || tries >= GATEWAY_SEND_ATTEMPTS || signal.aborted)
        return { sent: false, reason: error.reason };
      await clock.sleep(error.retryAfterMs ?? RATE_FALLBACK_MS, signal);
    }
  }
}
